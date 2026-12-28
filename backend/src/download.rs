//! 由管理员绑定单个导出文件。公开回调只消费已绑定的附件，不能读取历史。

use super::{SLOTS, fault, host, input};
use gateway_plugin_sdk::{
    PluginFault,
    call::{
        management::{ManagementRequest, ManagementResponse},
        middleware::MiddlewareHeader,
    },
    client::{TypedCall, TypedReply},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, time::Duration};
use tokio::{sync::Mutex, time::Instant};

pub(super) const PATH: &str = "donald.html";
const TTL: Duration = Duration::from_secs(120);
const MAX_PENDING: usize = 16;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    id: String,
    slot: usize,
    state: String,
}

struct Attachment {
    expires: Instant,
    filename: String,
    html: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Downloads(Mutex<HashMap<String, Attachment>>);

fn valid_state(state: &str) -> bool {
    (16..=256).contains(&state.len())
        && state
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

impl Downloads {
    pub(super) async fn prepare(
        &self,
        c: &TypedCall<ManagementRequest>,
    ) -> Result<Value, PluginFault> {
        let q: Export = input(c)?;
        if q.slot >= SLOTS || !valid_state(&q.state) {
            return Err(fault("下载参数无效"));
        }
        let (run, _) = host::read(&c.host, q.slot)
            .await?
            .ok_or_else(|| fault("历史记录不存在"))?;
        self.bind(q, &run).await
    }

    async fn bind(&self, q: Export, run: &Value) -> Result<Value, PluginFault> {
        if run["id"] != q.id
            || run["slot"] != q.slot
            || run["kind"] != "donald"
            || !(1..=64).contains(&q.id.len())
            || !q
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        {
            return Err(fault("绘图记录不匹配，请刷新列表"));
        }
        // 只导出引擎重建的静态 HTML，不回退到模型回答原文。
        let html = run["report"]["html"]
            .as_str()
            .filter(|s| (1..=256 * 1024).contains(&s.len()))
            .ok_or_else(|| fault("此轮没有可导出的 HTML"))?;
        let mut pending = self.0.lock().await;
        let now = Instant::now();
        pending.retain(|_, file| file.expires > now);
        if pending.len() >= MAX_PENDING || pending.contains_key(&q.state) {
            return Err(fault("下载票据重复或待下载文件过多，请稍后重试"));
        }
        let filename = format!("donald-{}.html", q.id);
        pending.insert(
            q.state,
            Attachment {
                expires: now + TTL,
                filename: filename.clone(),
                html: html.as_bytes().to_vec(),
            },
        );
        Ok(json!({"ready":true,"filename":filename}))
    }

    pub(super) async fn take(&self, request: &ManagementRequest) -> TypedReply<ManagementResponse> {
        if request.method == "GET"
            && request.path == PATH
            && let Some(state) = request
                .query
                .strip_prefix("state=")
                .filter(|s| valid_state(s))
            && let Some(file) = self.0.lock().await.remove(state)
            && file.expires > Instant::now()
        {
            return TypedReply::new(ManagementResponse {
                status: 200,
                content_type: "text/html".into(),
                headers: vec![MiddlewareHeader {
                    name: "content-disposition".into(),
                    value: format!("attachment; filename=\"{}\"", file.filename).into_bytes(),
                }],
            })
            .with_payload(file.html);
        }
        TypedReply::new(ManagementResponse {
            status: 410,
            content_type: "text/plain".into(),
            headers: vec![],
        })
        .with_payload(b"Download unavailable or expired.".to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const STATE: &str = "0123456789abcdef.0123456789abcdef";

    fn export() -> Export {
        Export {
            id: "123-7".into(),
            slot: 7,
            state: STATE.into(),
        }
    }

    fn request() -> ManagementRequest {
        ManagementRequest {
            method: "GET".into(),
            path: PATH.into(),
            query: format!("state={STATE}"),
            content_type: None,
            headers: vec![],
        }
    }

    #[tokio::test(start_paused = true)]
    async fn one_time_attachment_is_bound_to_the_exact_callback() {
        let downloads = Downloads::default();
        let mut q = request();
        let run = json!({"id":"123-7","slot":7,"kind":"donald","account_email":"private",
            "report":{"html":"<html></html>"}});
        assert!(downloads.bind(export(), &run).await.is_ok());
        assert!(downloads.bind(export(), &run).await.is_err());
        q.query.push_str("&slot=7");
        assert_eq!(downloads.take(&q).await.result.status, 410);
        q = request();
        q.method = "POST".into();
        assert_eq!(downloads.take(&q).await.result.status, 410);
        let reply = downloads.take(&request()).await;
        assert_eq!(reply.result.status, 200);
        assert_eq!(reply.result.content_type, "text/html");
        assert_eq!(reply.payload, b"<html></html>");
        assert_eq!(
            reply.result.headers[0].value,
            b"attachment; filename=\"donald-123-7.html\""
        );
        assert_eq!(downloads.take(&request()).await.result.status, 410);
        assert!(downloads.bind(export(), &run).await.is_ok());
        tokio::time::advance(TTL).await;
        assert_eq!(downloads.take(&request()).await.result.status, 410);
    }

    #[tokio::test]
    async fn rejects_unrelated_or_raw_answers() {
        let downloads = Downloads::default();
        let mut run = json!({"id":"123-7","slot":7,"kind":"pelican","report":{"html":"other"}});
        assert!(downloads.bind(export(), &run).await.is_err());
        run["kind"] = json!("donald");
        run["slot"] = json!(8);
        assert!(downloads.bind(export(), &run).await.is_err());
        run["slot"] = json!(7);
        run["report"] = Value::Null;
        run["attempts"] = json!([{"answer":"<script>raw</script>"}]);
        assert!(downloads.bind(export(), &run).await.is_err());
        assert_eq!(downloads.take(&request()).await.result.status, 410);
    }
}
