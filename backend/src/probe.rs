//! 手动音频和采样探测。只报告本次请求的观测值，绝不变更账号状态。

use gateway_plugin_sdk::{ErrorCode, PluginFault};
use serde_json::{Value, json};

const SHORT: &str = "audio_too_short";
const UNSUPPORTED: &str = "audio_input_not_supported";

fn audio_code(code: Option<&str>, message: &str) -> Option<&'static str> {
    let text = message.trim().trim_end_matches('.');
    match code {
        Some(SHORT) => Some(SHORT),
        Some(UNSUPPORTED) => Some(UNSUPPORTED),
        _ if text.eq_ignore_ascii_case("The audio input is too short") => Some(SHORT),
        _ if text.eq_ignore_ascii_case("Audio input is not supported by this model") => {
            Some(UNSUPPORTED)
        }
        _ => None,
    }
}

pub fn audio_event(event: &Value) -> Option<&'static str> {
    let error = event
        .get("error")
        .filter(|v| v.is_object())
        .or_else(|| event.pointer("/response/error"))
        .unwrap_or(event);
    for status in [&event["status"], &error["status"]] {
        if status
            .as_u64()
            .is_some_and(|n| !matches!(n, 200 | 400 | 422))
        {
            return None;
        }
    }
    audio_code(
        error["code"].as_str(),
        error["message"].as_str().unwrap_or(""),
    )
}

// RPC v7 nests the HTTP reply under provider.response, v9 carries its bytes separately.
#[cfg(feature = "rpc-v7")]
fn response(error: &PluginFault) -> (Option<u16>, Option<std::borrow::Cow<'_, [u8]>>) {
    let Some(response) = error
        .details
        .as_ref()
        .and_then(|d| d.pointer("/provider/response"))
        .filter(|v| v.is_object())
    else {
        return (None, None);
    };
    let status = response["status"]
        .as_u64()
        .and_then(|s| u16::try_from(s).ok())
        .unwrap_or(0);
    let body = response["body"].as_array().and_then(|bytes| {
        bytes
            .iter()
            .map(|b| u8::try_from(b.as_u64()?).ok())
            .collect::<Option<Vec<u8>>>()
    });
    (Some(status), body.map(std::borrow::Cow::Owned))
}
#[cfg(not(feature = "rpc-v7"))]
fn response(error: &PluginFault) -> (Option<u16>, Option<std::borrow::Cow<'_, [u8]>>) {
    let r = error.response.as_ref();
    (
        r.map(|v| v.status),
        r.map(|v| std::borrow::Cow::Borrowed(v.body.as_slice())),
    )
}

// Only the two allow-listed codes are copied into history. Generic 400s,
// auth failures, timeouts and incomplete replies are never evidence.
fn audio_fault(error: &PluginFault) -> Option<&'static str> {
    let (status, raw_body) = response(error);
    if matches!(
        error.code,
        ErrorCode::PermissionDenied
            | ErrorCode::Rejected
            | ErrorCode::Capacity
            | ErrorCode::Timeout
            | ErrorCode::Cancelled
    ) || [error.http_status, status]
        .into_iter()
        .flatten()
        .any(|s| !matches!(s, 200 | 400 | 422))
    {
        return None;
    }
    let details = error.details.as_ref().unwrap_or(&Value::Null);
    let code = details["provider"]["code"]
        .as_str()
        .or_else(|| details["code"].as_str());
    audio_code(code, &error.message).or_else(|| {
        let provider = details["provider"]["raw_upstream_error"]
            .as_str()
            .map(str::as_bytes);
        let body = raw_body.as_deref();
        [provider, body].into_iter().flatten().find_map(|raw| {
            let event = serde_json::from_slice(raw).ok()?;
            audio_event(&event)
        })
    })
}

pub fn record_failure(kind: &Value, attempt: &mut Value, error: &PluginFault) {
    if *kind == "audio"
        && let Some(code) = audio_fault(error)
    {
        // A modality decision was observed, not an assistant text reply.
        attempt["audio_error"] = json!(code);
        attempt["status"] = json!("completed");
    } else {
        attempt["error"] = json!(error.message.chars().take(400).collect::<String>());
    }
}

pub fn report(kind: &Value, model: &Value, attempt: &Value) -> Value {
    let mut result = json!({
        "signal":"unknown",
        "observation":"请求失败",
        "top_p":attempt["top_p"],
        "source":attempt["source"]
    });
    if attempt["status"] != "completed" {
        result["error"] = attempt["error"].clone();
        return result;
    }
    let (signal, observation) = if *kind == "audio" {
        let answer = attempt["answer"].as_str().unwrap_or("").trim();
        match attempt["audio_error"].as_str() {
            Some(SHORT) => ("clear", "audio_too_short · 已校验音频时长"),
            Some(UNSUPPORTED) => ("hit", "audio_input_not_supported · 不支持音频"),
            _ if answer.eq_ignore_ascii_case("AUDIO") => ("clear", "AUDIO · 已识别音频"),
            _ if answer.eq_ignore_ascii_case("NONE") => ("hit", "NONE · 未识别音频"),
            _ => ("unknown", "未按要求单独回复 AUDIO 或 NONE"),
        }
    } else {
        match attempt["top_p"].as_f64() {
            None => ("unknown", "未返回 top_p"),
            Some(_) if *model != "gpt-6.3-astra" => ("unknown", "仅记录采样值，未应用 Astra 规则"),
            Some(0.98) => ("hit", "top_p = 0.98"),
            Some(1.0) => ("clear", "top_p = 1"),
            Some(_) => ("unknown", "采样值不在判定范围内"),
        }
    };
    result["signal"] = json!(signal);
    result["observation"] = json!(observation);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(not(feature = "rpc-v7"))]
    use gateway_plugin_sdk::FaultResponse;

    #[test]
    fn only_explicit_modality_errors_are_interpreted() {
        let mut fault = PluginFault::new(ErrorCode::Upstream, "Invalid parameter");
        fault.http_status = Some(400);
        fault.details = Some(json!({"provider":{"code":"invalid_value"}}));
        assert_eq!(audio_fault(&fault), None);
        let bytes = br#"{"error":{"code":"invalid_value","message":"The audio input is too short.","extra":"private body"}}"#.to_vec();
        #[cfg(feature = "rpc-v7")]
        {
            fault.details.as_mut().unwrap()["provider"]["response"] =
                json!({"status":400,"body":bytes});
        }
        #[cfg(not(feature = "rpc-v7"))]
        {
            fault.response = Some(Box::new(FaultResponse {
                body: bytes,
                headers: vec![],
                content_type: None,
                status: 400,
            }));
        }
        let mut attempt = json!({"status":"failed"});
        record_failure(&json!("audio"), &mut attempt, &fault);
        assert_eq!(attempt, json!({"status":"completed","audio_error":SHORT}));
        assert_eq!(
            report(&json!("audio"), &json!("m"), &attempt)["signal"],
            "clear"
        );
        #[cfg(feature = "rpc-v7")]
        {
            fault.details.as_mut().unwrap()["provider"]["response"]["status"] = json!(403);
        }
        #[cfg(not(feature = "rpc-v7"))]
        {
            fault.response.as_mut().unwrap().status = 403;
        }
        assert_eq!(audio_fault(&fault), None);
        #[cfg(not(feature = "rpc-v7"))]
        {
            fault.response = None;
        }
        fault.details = Some(
            json!({"provider":{"raw_upstream_error":r#"{"error":{"code":"audio_input_not_supported"}}"#}}),
        );
        assert_eq!(audio_fault(&fault), Some(UNSUPPORTED));
        fault.http_status = Some(429);
        assert_eq!(audio_fault(&fault), None);
        fault.http_status = None;
        fault.code = ErrorCode::PermissionDenied;
        assert_eq!(audio_fault(&fault), None);
        let mut other = json!({"status":"failed"});
        record_failure(&json!("top_p"), &mut other, &fault);
        assert_eq!(other["status"], "failed");
        assert_eq!(other["error"], "Invalid parameter");
    }

    #[test]
    fn top_p_only_interprets_documented_values_on_astra() {
        let mut attempt = json!({"status":"completed"});
        for (value, signal) in [
            (json!(1), "clear"),
            (json!(0.98), "hit"),
            (json!(0.981), "unknown"),
            (Value::Null, "unknown"),
        ] {
            attempt["top_p"] = value;
            assert_eq!(
                report(&json!("top_p"), &json!("gpt-6.3-astra"), &attempt)["signal"],
                signal
            );
            assert_eq!(
                report(&json!("top_p"), &json!("other"), &attempt)["signal"],
                "unknown"
            );
        }
    }
}
