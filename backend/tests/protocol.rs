//! 指定账号调用、状态持久化和请求失败分类的协议集成测试

#[cfg(feature = "rpc-v7")]
extern crate gateway_plugin_sdk_v7 as gateway_plugin_sdk;

use futures_util::FutureExt;
use gateway_plugin_sdk::{
    CallContext, Frame, Handshake, Manifest, Message, PROTOCOL_VERSION, RequestContext, Stage,
    call::{
        host::ModelEventBatch,
        model::{ExecutionEvent, WireEvent, WirePayload},
    },
    client::{PluginSession, SessionConfig, read_frame, write_frame},
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, sync::Arc};
use tokio::io::{AsyncRead, AsyncWrite};
trait Transport: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Transport for T {}
#[derive(Clone, Copy)]
enum WireMode {
    Json,
    Sse,
    WebSocket,
    RawWebSocket,
    InvalidWebSocket,
}
struct Harness {
    wire_mode: WireMode,
    io: Box<dyn Transport>,
    task: tokio::task::JoinHandle<()>,
    records: BTreeMap<String, (Value, u64)>,
    callbacks: Vec<String>,
    accounts: Vec<Value>,
    requests: Vec<(Value, Value)>,
    answer: &'static str,
    event: Option<Value>,
    delta_batches: usize,
    fail: bool,
    fail_state_put: bool,
    end: bool,
    stream_open: bool,
    stream_closes: usize,
    sequence: u64,
    timeout_ms: u64,
    delays: BTreeMap<&'static str, (u64, bool)>,
}
impl Drop for Harness {
    fn drop(&mut self) {
        // Best-effort clean shutdown before the simulated host drops its pipe.
        let _ = write_frame(&mut self.io, &Frame::control(Message::Shutdown)).now_or_never();
        self.task.abort()
    }
}
impl Harness {
    async fn new(wire_mode: WireMode) -> Self {
        Self::connect(wire_mode, std::env::var("CANDY_TEST_PLUGIN").ok()).await
    }
    async fn connect(wire_mode: WireMode, executable: Option<String>) -> Self {
        let (mut io, task): (Box<dyn Transport>, _) = if let Some(executable) = executable {
            let mut command = tokio::process::Command::new(executable);
            command
                .env_clear()
                .current_dir(std::env::var("CANDY_TEST_DIRECTORY").unwrap())
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::inherit())
                .kill_on_drop(true);
            let mut child = command.spawn().unwrap();
            let reader = child.stdout.take().unwrap();
            let writer = child.stdin.take().unwrap();
            (
                Box::new(tokio::io::join(reader, writer)),
                tokio::spawn(async move {
                    let _ = child.wait().await;
                }),
            )
        } else {
            let (io, plugin_io) = tokio::io::duplex(4 * 1024 * 1024);
            let plugin = cps_codex_candy_eval::plugin().unwrap();
            let task = tokio::spawn(async move {
                let (r, w) = tokio::io::split(plugin_io);
                let mut session = PluginSession::accept(r, w, SessionConfig::default())
                    .await
                    .unwrap();
                session
                    .set_call_budgets(
                        [
                            (
                                Stage::Management,
                                cps_codex_candy_eval::MANAGEMENT_TIMEOUT_MS,
                            ),
                            (
                                Stage::Maintenance,
                                cps_codex_candy_eval::MAINTENANCE_TIMEOUT_MS,
                            ),
                        ]
                        .into(),
                    )
                    .unwrap();
                session.run(plugin).await.unwrap();
            });
            (Box::new(io), task)
        };
        let manifest = Manifest::from_author_slice(include_bytes!("../../plugin.json")).unwrap();
        write_frame(
            &mut io,
            &Frame::control(Message::Hello {
                handshake: Handshake {
                    protocol_version: PROTOCOL_VERSION,
                    artifact_sha256: "b".repeat(64),
                    plugin_id: "local.codex-candy-eval".into(),
                    instance_id: "fixture".into(),
                    generation: 1,
                    incarnation: "fixture".into(),
                    configuration: json!({}),
                    contributes: manifest.contributes,
                },
            }),
        )
        .await
        .unwrap();
        match read_frame(&mut io).await.unwrap().message {
            Message::Ready {
                protocol_version,
                call_budgets,
                ..
            } => {
                assert_eq!(
                    protocol_version,
                    if cfg!(feature = "rpc-v7") { 7 } else { 9 }
                );
                assert_eq!(call_budgets[&Stage::Management], 170_000);
                assert_eq!(call_budgets[&Stage::Maintenance], 660_000);
            }
            _ => panic!("plugin did not complete RPC handshake"),
        }
        Self {
            io,
            task,
            records: BTreeMap::new(),
            callbacks: vec![],
            accounts: vec![account()],
            requests: vec![],
            answer: "答案为 21。",
            event: None,
            delta_batches: 0,
            fail: false,
            fail_state_put: false,
            end: true,
            stream_open: false,
            stream_closes: 0,
            wire_mode,
            sequence: 1,
            timeout_ms: cps_codex_candy_eval::MANAGEMENT_TIMEOUT_MS,
            delays: BTreeMap::new(),
        }
    }
    async fn send_call(&mut self, path: &str, body: Option<Value>) -> u64 {
        let call_id = self.sequence;
        self.sequence += 2;
        let method = if body.is_some() { "POST" } else { "GET" };
        let (path, query) = path.split_once('?').unwrap_or((path, ""));
        let (rpc, stage, timeout_ms) = if path == "plugin.reconcile" {
            (
                "plugin.reconcile",
                Stage::Maintenance,
                cps_codex_candy_eval::MAINTENANCE_TIMEOUT_MS,
            )
        } else if path == "donald.html" {
            ("management.callback", Stage::PublicManagement, 120_000)
        } else {
            ("management.handle", Stage::Management, self.timeout_ms)
        };
        write_frame(
            &mut self.io,
            &Frame {
                message: Message::Call {
                    id: call_id,
                    method: rpc.into(),
                    context: CallContext {
                        call_id,
                        instance_id: "fixture".into(),
                        generation: 1,
                        incarnation: "fixture".into(),
                        stage,
                        timeout_ms,
                        resource_stream: false,
                        resource_scope_id: "fixture".into(),
                        request_id: None,
                        attempt_id: None,
                        account_id: None,
                        credential_revision: None,
                        request: (stage != Stage::Maintenance).then(||Arc::new(RequestContext {
                            method: method.into(),
                            uri: format!("/api/plugins/fixture/{path}"),
                            http_version: "HTTP/1.1".into(),
                            headers: vec![gateway_plugin_sdk::call::middleware::MiddlewareHeader {
                                name: "x-fixture".into(),
                                value: vec![0xff, 0x80],
                            }],
                            peer_addr: None,
                            client_ip: None,
                        })),
                    },
                    params: if stage==Stage::Maintenance { json!({}) } else {json!({"method":method,"path":path,"query":query,"content_type":body.as_ref().map(|_|"application/json"),"headers":[]})},
                },
                payload: body.map(|v|serde_json::to_vec(&v).unwrap()).unwrap_or_default(),
            },
        ).await.unwrap();
        call_id
    }
    async fn api(&mut self, path: &str, body: Option<Value>) -> (u64, Value) {
        let call_id = self.send_call(path, body).await;
        let mut worker = None;
        let mut ack = None;
        loop {
            let frame =
                tokio::time::timeout(std::time::Duration::from_secs(20), read_frame(&mut self.io))
                    .await
                    .unwrap()
                    .unwrap();
            match frame.message {
                Message::Callback {
                    id, method, params, ..
                } => {
                    if method == "host.state.put" && self.fail_state_put {
                        write_frame(
                            &mut self.io,
                            &Frame::control(Message::Error {
                                id,
                                error: gateway_plugin_sdk::PluginFault::new(
                                    gateway_plugin_sdk::ErrorCode::Capacity,
                                    "state quota is exhausted",
                                ),
                            }),
                        )
                        .await
                        .unwrap();
                        continue;
                    }
                    let (result, payload) = self.callback(&method, params, frame.payload);
                    if let Some((seconds, respond)) = self.delays.remove(method.as_str()) {
                        // 只在进程内会话推进 Tokio 时间，模拟宿主长时间没有返回回调
                        tokio::time::pause();
                        tokio::time::advance(std::time::Duration::from_secs(seconds)).await;
                        tokio::time::resume();
                        if !respond {
                            continue;
                        }
                    }
                    write_frame(
                        &mut self.io,
                        &Frame {
                            message: Message::Result { id, result },
                            payload,
                        },
                    )
                    .await
                    .unwrap();
                }
                Message::Suspend { id, epoch } => {
                    assert!(id == call_id || Some(id) == worker);
                    assert!(epoch > 0);
                }
                Message::Resume { id, epoch } => {
                    assert!(id == call_id || Some(id) == worker);
                    write_frame(
                        &mut self.io,
                        &Frame::control(Message::Resumed { id, epoch }),
                    )
                    .await
                    .unwrap();
                }
                Message::CallbackConsumed { parent_id, .. } => {
                    assert!(parent_id == call_id || Some(parent_id) == worker);
                    // Single-run draw fixture: after state lookup, issue an independent CPS tick.
                    if path == "api/draw" && worker.is_none() {
                        tokio::task::yield_now().await;
                        worker = Some(self.send_call("plugin.reconcile", None).await);
                    }
                }
                Message::Result { id, result } if Some(id) == worker => {
                    assert_eq!(result, json!({}));
                    return ack
                        .expect("submission must be acknowledged before a slow model finishes");
                }
                Message::Result { id, result } => {
                    assert_eq!(id, call_id);
                    let response = (
                        result["status"].as_u64().unwrap(),
                        serde_json::from_slice(&frame.payload).unwrap(),
                    );
                    if worker.is_none() {
                        return response;
                    }
                    ack = Some(response);
                }
                _ => panic!("unexpected protocol message"),
            }
        }
    }
    fn callback(&mut self, method: &str, p: Value, body: Vec<u8>) -> (Value, Vec<u8>) {
        self.callbacks.push(method.to_owned());
        match method {
            "host.data.accounts.list" => {
                let query: Value = serde_json::from_slice(&body).unwrap();
                assert_eq!(query["provider_id"], "openai");
                let second = query["cursor"] == "a";
                let mut rows = self.accounts.clone();
                rows.retain(|a| (a["account_id"] != "a") == second);
                for a in &mut rows {
                    a["updated_at_ms"] = json!(1234);
                    a["group_ids"] = if second {
                        json!([])
                    } else {
                        json!(["g1", "g2"])
                    };
                }
                (json!({}), serde_json::to_vec(&json!({"schema_version":1,"accounts":rows,"next_cursor":if second {None} else {Some("a")}})).unwrap())
            }
            "host.data.access.check" => {
                let query: Value = serde_json::from_slice(&body).unwrap();
                assert!(query["upstream_model"].is_null());
                let rows: Vec<_> = query["account_ids"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|id| json!({"account_id":id,"allowed":id!="restricted"}))
                    .collect();
                (json!({}), serde_json::to_vec(&json!({"schema_version":1,"client_key_id":query["client_key_id"],"accounts":rows})).unwrap())
            }
            "host.auth.list" => (
                json!({}),
                serde_json::to_vec(&json!({"accounts":self.accounts,"next_cursor":null})).unwrap(),
            ),
            "host.auth.get_runtime" => {
                let q: Value = serde_json::from_slice(&body).unwrap();
                let account = self
                    .accounts
                    .iter()
                    .find(|a| a["account_id"] == q["account_id"])
                    .unwrap();
                (json!({}), serde_json::to_vec(account).unwrap())
            }
            "host.keys.list" => {
                assert_eq!(p["limit"], 200);
                let page = if p["cursor"].is_null() {
                    json!({"keys":[{"id":"disabled","enabled":false}],"next_cursor":"next"})
                } else {
                    assert_eq!(p["cursor"], "next");
                    json!({"keys":[{"id":"k","name":"Test key","enabled":true,"secret":"private"}],"next_cursor":null})
                };
                (page, vec![])
            }
            "host.models.list" => {
                assert_eq!(p["client_key_id"], "k");
                (json!({"models":["test-model","gpt-6.3-astra"]}), vec![])
            }
            "host.state.get" => {
                let record = self
                    .records
                    .get(p["key"].as_str().unwrap())
                    .map(|(v, rev)| json!({"value":v,"version":rev,"schema_version":1}));
                (json!({"record":record}), vec![])
            }
            "host.state.put" => {
                let key = p["key"].as_str().unwrap().to_owned();
                let rev = self.records.get(&key).map(|(_, v)| *v);
                assert_eq!(p["expected_version"], json!(rev));
                let version = rev.unwrap_or(0) + 1;
                self.records.insert(key, (p["value"].clone(), version));
                (json!({"version":version}), vec![])
            }
            "host.model.execute_stream" => {
                assert!(!self.stream_open);
                self.stream_open = true;
                assert_eq!(p["client_key_id"], "k");
                assert_eq!(p["account_id"], "a");
                assert_eq!(p["provider"], "openai");
                let body: Value = serde_json::from_slice(&body).unwrap();
                self.requests.push((p, body));
                (
                    json!({"stream":"stream-1","request_id":"request-1"}),
                    vec![],
                )
            }
            "host.model.stream_read" => {
                let limit = if PROTOCOL_VERSION == 7 {
                    1024 * 1024
                } else {
                    4 * 1024 * 1024
                };
                assert_eq!(p["maximum_bytes"], limit);
                assert!(self.stream_open);
                let end = self.end && self.delta_batches == 0;
                if end {
                    self.stream_open = false;
                }
                let data = if self.delta_batches > 0 {
                    self.delta_batches -= 1;
                    json!({"type":"response.output_text.delta","delta":"x","metadata":"a".repeat(96*1024)})
                } else if let Some(event) = self.event.take() {
                    event
                } else if self.fail {
                    json!({"type":"response.incomplete"})
                } else {
                    json!({"type":"response.completed","response":{"id":"response-1","status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":self.answer}]}],"usage":{"input_tokens":123,"output_tokens":8}}})
                };
                let batch = ModelEventBatch {
                    events: vec![ExecutionEvent {
                        facts: vec![],
                        host: None,
                        wire: Some(WireEvent {
                            protocol: "openai".into(),
                            payload: match self.wire_mode {
                                WireMode::Json => WirePayload::Json {
                                    data,
                                    event: None,
                                    id: None,
                                    retry: None,
                                    raw_sse: None,
                                },
                                WireMode::Sse => WirePayload::RawSse {
                                    frame: format!("data: {}\n\n", data).into_bytes(),
                                },
                                WireMode::WebSocket => WirePayload::WebSocket {
                                    event: None,
                                    message: serde_json::to_vec(&data).unwrap(),
                                    data: Some(data),
                                },
                                WireMode::RawWebSocket => WirePayload::WebSocket {
                                    event: None,
                                    message: serde_json::to_vec(&data).unwrap(),
                                    data: None,
                                },
                                WireMode::InvalidWebSocket => WirePayload::WebSocket {
                                    event: None,
                                    message: b"not-json".to_vec(),
                                    data: None,
                                },
                            },
                        }),
                    }],
                };
                let payload = batch.encode().unwrap();
                assert!(payload.len() <= limit);
                (json!({"events":1,"end":end}), payload)
            }
            "host.model.stream_close" => {
                assert!(
                    self.stream_open,
                    "EOF already releases the host stream handle"
                );
                self.stream_open = false;
                self.stream_closes += 1;
                (json!({}), vec![])
            }
            _ => panic!("unexpected callback {method}"),
        }
    }
}
fn account() -> Value {
    json!({"account_id":"a","provider_id":"openai","name":"Fixture account","email":null,"plan_type":"pro","enabled":true,"authentication_kind":"oauth","upstream_user_id":"user-a","upstream_account_id":"org-a","credential_revision":1})
}
fn start() -> Value {
    json!({"account_id":"a","key_id":"k","model":"test-model","kind":"candy","effort":"low","variant":"original","runs":1})
}
#[tokio::test]
async fn parallel_accounts_within_limit_and_duplicate_step_is_rejected() {
    let mut h = Harness::new(WireMode::Json).await;
    for name in ["b", "c", "d", "e", "f", "g", "h", "i", "j"] {
        let mut a = account();
        a["account_id"] = json!(name);
        a["upstream_user_id"] = json!(format!("user-{name}"));
        a["upstream_account_id"] = json!(format!("org-{name}"));
        h.accounts.push(a);
    }
    let mut identities = Vec::new();
    for name in ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"] {
        let mut request = start();
        request["account_id"] = json!(name);
        let (status, response) = h.api("api/start", Some(request)).await;
        assert_eq!(status, 200);
        identities.push(json!({"id":response["run"]["id"],"slot":response["run"]["slot"]}));
    }
    h.send_call("api/steps", Some(json!({"runs":identities})))
        .await;
    h.send_call("api/step", Some(identities[0].clone())).await;
    let mut pending = Vec::new();
    let mut results = BTreeMap::new();
    let mut released = false;
    while results.len() < 2 {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(20), read_frame(&mut h.io))
            .await
            .unwrap()
            .unwrap();
        match frame.message {
            Message::Callback {
                id, method, params, ..
            } if method == "host.model.execute_stream" => {
                pending.push((id, params["account_id"].as_str().unwrap().to_owned()));
            }
            Message::Callback {
                id, method, params, ..
            } => {
                let (result, payload) = h.callback(&method, params, frame.payload);
                write_frame(
                    &mut h.io,
                    &Frame {
                        message: Message::Result { id, result },
                        payload,
                    },
                )
                .await
                .unwrap();
            }
            Message::Suspend { .. } | Message::CallbackConsumed { .. } => {}
            Message::Resume { id, epoch } => {
                write_frame(&mut h.io, &Frame::control(Message::Resumed { id, epoch }))
                    .await
                    .unwrap()
            }
            Message::Result { id, result } => {
                results.insert(
                    id,
                    (
                        result["status"].as_u64().unwrap(),
                        serde_json::from_slice::<Value>(&frame.payload).unwrap(),
                    ),
                );
            }
            _ => panic!("unexpected protocol message"),
        }
        if !released && pending.len() == 10 && results.len() == 1 {
            released = true;
            for (id, _) in &pending {
                write_frame(
                    &mut h.io,
                    &Frame::control(Message::Error {
                        id: *id,
                        error: gateway_plugin_sdk::PluginFault::new(
                            gateway_plugin_sdk::ErrorCode::Upstream,
                            "fixture failure",
                        ),
                    }),
                )
                .await
                .unwrap();
            }
        }
    }
    assert!(
        released,
        "ten accounts must reach the model before any is released"
    );
    assert_eq!(
        pending
            .iter()
            .map(|(_, id)| id)
            .collect::<std::collections::BTreeSet<_>>()
            .len(),
        10
    );
    assert_eq!(results.values().filter(|(s, _)| *s == 200).count(), 1);
    assert_eq!(results.values().filter(|(s, _)| *s == 409).count(), 1);
    for (_, (status, body)) in results {
        if status == 200 {
            assert_eq!(body["results"].as_array().unwrap().len(), 10);
            for row in body["results"].as_array().unwrap() {
                assert_eq!(row["summary"]["id"], row["id"]);
                assert!(row["summary"]["identity"].is_null());
                assert!(row["summary"]["attempts"][0]["answer"].is_null());
            }
            assert!(
                body["results"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .all(|r| r["status"] == "completed")
            );
        }
    }
}
#[tokio::test]
async fn pinned_account_persistence_and_failure_classification() {
    for wire_mode in [
        WireMode::Json,
        WireMode::Sse,
        WireMode::WebSocket,
        WireMode::RawWebSocket,
    ] {
        let mut h = Harness::new(wire_mode).await;
        let (status, b) = h.api("api/start", Some(start())).await;
        assert_eq!(status, 200, "{b}");
        let id = json!({"id":b["run"]["id"],"slot":b["run"]["slot"]});
        let (status, b) = h.api("api/step", Some(id.clone())).await;
        assert_eq!(status, 200, "{b}");
        assert_eq!(b["run"]["report"]["correct"], 1);
        assert_eq!(h.requests.len(), 1);
        let body = &h.requests[0].1;
        assert!(body["input"].as_array().unwrap().len() >= 6);
        assert_eq!(body["tool_choice"], "auto");
        let (status, _) = h.api("api/step", Some(id)).await;
        assert_eq!(status, 400);
        assert_eq!(h.requests.len(), 1);
        let (_, history) = h.api("api/history", None).await;
        assert_eq!(history["runs"][0]["attempts"][0]["request_id"], "request-1");
        h.fail = true;
        let (_, b) = h.api("api/start", Some(start())).await;
        let id = json!({"id":b["run"]["id"],"slot":b["run"]["slot"]});
        let (_, b) = h.api("api/step", Some(id)).await;
        assert_eq!(b["run"]["report"]["valid"], 0);
        assert_eq!(b["run"]["attempts"][0]["status"], "failed");
        assert_eq!(b["run"]["report"]["correct"], 0);
        assert!(
            b["run"]["attempts"][0]["error"]
                .as_str()
                .unwrap()
                .contains("不完整响应")
        );
        assert_eq!(h.stream_closes, 0);
    }
}

#[tokio::test]
async fn donald_is_one_tool_free_turn_with_html_saved_for_manual_comparison() {
    let mut h = Harness::new(WireMode::Json).await;
    h.answer = r#"<!doctype html><html><head><title>Test</title></head><body><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="none" stroke="black"><path d="M1 1L2 2"/></svg></body></html>"#;
    let mut request = start();
    request["kind"] = json!("donald");
    request["effort"] = json!("high");
    let (status, body) = h.api("api/start", Some(request)).await;
    assert_eq!(status, 200, "{body}");
    let run = &body["run"];
    assert_eq!(run["jobs"].as_array().unwrap().len(), 1);
    let identity = json!({"id":run["id"],"slot":run["slot"]});
    let (status, batch) = h.api("api/steps", Some(json!({"runs":[identity]}))).await;
    assert_eq!(status, 200, "{batch}");
    assert_eq!(batch["results"][0]["status"], "completed", "{batch}");
    assert_eq!(h.requests.len(), 1);
    let body = &h.requests[0].1;
    assert_eq!(body["reasoning"]["effort"], "high");
    assert_eq!(body["tool_choice"], "none");
    let input = body["input"].as_array().unwrap();
    for item in input.iter().chain([body]) {
        assert!(item["tools"].is_null() || item["tools"] == json!([]));
    }
    let user = input.last().unwrap();
    assert_eq!(user["role"], "user");
    let text = &user["content"][0]["text"];
    assert_eq!(text, &run["jobs"][0]["prompt"]);
    let prompt = text.as_str().unwrap().to_lowercase().replace(' ', "");
    for rule in ["唐老鸭", "黑白", "html", "svg", "10笔", "工具", "image"] {
        assert!(prompt.contains(rule), "missing {rule} in {prompt}");
    }

    let (status, history) = h.api("api/history", Some(json!({"cursor":0}))).await;
    assert_eq!(status, 200);
    let summary = &history["runs"][0];
    assert_eq!(summary["kind"], "donald");
    assert_eq!(summary["has_drawing"], true, "{summary}");
    assert_eq!(summary["report"]["strokes"], 1);
    assert!(summary["report"]["html"].is_null());
    assert!(summary["attempts"][0]["answer"].is_null());
    let (status, detail) = h.api("api/run", Some(identity)).await;
    assert_eq!(status, 200);
    let saved = &detail["run"];
    assert_eq!(saved["attempts"][0]["answer"], h.answer);
    assert!(saved["attempts"][0]["correct"].is_null());
    assert!(saved["report"]["correct"].is_null());
    assert_eq!(saved["report"]["strokes"], 1);
    let html = saved["report"]["html"].as_str().unwrap();
    assert!(html.contains("<html") && html.contains("<svg") && html.contains("<path"));

    let state = format!("{}.{}", "a".repeat(32), "b".repeat(64));
    let request = json!({"id":run["id"],"slot":run["slot"],"state":state});
    let (status, attachment) = h.api("api/download", Some(request)).await;
    assert_eq!(status, 200, "{attachment}");
    let filename = format!("donald-{}.html", run["id"].as_str().unwrap());
    assert_eq!(attachment["filename"], filename);
    for expected in [200, 410] {
        let call_id = h
            .send_call(&format!("donald.html?state={state}"), None)
            .await;
        let frame = read_frame(&mut h.io).await.unwrap();
        let Message::Result { id, result } = frame.message else {
            panic!("callback must return without a host lookup");
        };
        assert_eq!(id, call_id);
        assert_eq!(result["status"], expected);
        if expected == 200 {
            assert_eq!(frame.payload, html.as_bytes());
            assert_eq!(result["content_type"], "text/html");
            let headers: Vec<gateway_plugin_sdk::call::middleware::MiddlewareHeader> =
                serde_json::from_value(result["headers"].clone()).unwrap();
            assert_eq!(headers[0].name, "content-disposition");
            assert_eq!(
                headers[0].value,
                format!("attachment; filename=\"{filename}\"").as_bytes()
            );
        } else {
            assert_ne!(frame.payload, html.as_bytes());
        }
    }
    assert_eq!(h.requests.len(), 1, "downloading must not rerun the test");
}

#[tokio::test]
async fn invalid_websocket_is_request_failure_not_wrong_answer() {
    let mut h = Harness::new(WireMode::InvalidWebSocket).await;
    h.end = false;
    let (status, body) = h.api("api/start", Some(start())).await;
    assert_eq!(status, 200);
    let identity = json!({"id":body["run"]["id"],"slot":body["run"]["slot"]});
    let (status, body) = h.api("api/step", Some(identity)).await;
    assert_eq!(status, 200);
    assert_eq!(body["run"]["report"]["valid"], 0);
    assert_eq!(body["run"]["attempts"][0]["status"], "failed");
    assert_eq!(h.requests.len(), 1);
    assert_eq!(h.stream_closes, 1);
    assert!(!h.stream_open);
}

#[tokio::test]
async fn key_picker_reads_only_enabled_key_metadata() {
    let mut h = Harness::new(WireMode::Json).await;
    let (status, body) = h.api("api/keys", None).await;
    assert_eq!(status, 200);
    assert_eq!(body, json!({"keys":[{"id":"k","name":"Test key"}]}));
    assert_eq!(h.callbacks, ["host.keys.list", "host.keys.list"]);

    h.callbacks.clear();
    h.accounts[0]["material"] = json!({"access_token":"must-not-be-returned"});
    let (status, body) = h.api("api/accounts", None).await;
    assert_eq!(status, 200);
    assert_eq!(body["accounts"][0]["group_ids"], json!(["g1", "g2"]));
    assert!(!body.to_string().contains("must-not-be-returned"));
    assert!(h.callbacks.iter().all(|method| matches!(
        method.as_str(),
        "host.auth.list" | "host.data.accounts.list"
    )));
    assert!(h.requests.is_empty());
}

#[tokio::test]
async fn account_facts_and_legacy_history_are_readable_without_bulk_answers() {
    let mut h = Harness::new(WireMode::Json).await;
    h.accounts[0]["name"] = json!("openai OAuth");
    h.accounts[0]["email"] = json!("us-east@example.invalid");
    h.accounts[0]["material"] = json!({"access_token":"must-not-be-returned"});
    let mut disabled = account();
    disabled["account_id"] = json!("disabled");
    disabled["enabled"] = json!(false);
    h.accounts.push(disabled);
    let (status, body) = h.api("api/bootstrap", None).await;
    assert_eq!(status, 200);
    assert_eq!(body["accounts"].as_array().unwrap().len(), 2);
    assert_eq!(body["accounts"][0]["email"], "us-east@example.invalid");
    assert_eq!(body["accounts"][0]["group_ids"], json!(["g1", "g2"]));
    assert_eq!(body["accounts"][1]["group_ids"], json!([]));
    assert_eq!(body["accounts"][1]["enabled"], false);
    assert!(!body.to_string().contains("must-not-be-returned"));
    let mut request = start();
    request["account_id"] = json!("disabled");
    assert_eq!(h.api("api/start", Some(request)).await.0, 400);
    assert!(h.requests.is_empty());

    // 旧 schema v1 的全量历史包含正文但没有邮箱快照，读取不能修改保存内容
    for slot in 0..64 {
        let run = json!({"id":format!("legacy-{slot}"),"slot":slot,"created_at":slot,"account_id":if slot%2==0 {"a"}else{"removed"},"account_name":"openai OAuth","kind":"pelican","status":"completed","jobs":[{"prompt":"private-job"}],"identity":["private-identity"],"credential_revision":1,"attempts":[{"answer":"A".repeat(100_000),"status":"completed"}],"report":{"html":"<svg>drawing</svg>"}});
        h.records.insert(slot.to_string(), (run, 7));
    }
    let original = h.records.clone();
    let (status, history) = h.api("api/history", None).await;
    assert_eq!(status, 200);
    let rows = history["runs"].as_array().unwrap();
    assert_eq!(rows.len(), 64);
    assert_eq!(rows[0]["id"], "legacy-63");
    assert_eq!(rows[0]["account_id"], "removed");
    assert_eq!(rows[0]["has_drawing"], true);
    assert!(rows[0]["jobs"].is_null());
    assert!(rows[0]["attempts"][0]["answer"].is_null());
    assert!(rows[0]["report"]["html"].is_null());
    assert!(serde_json::to_vec(&history).unwrap().len() < 64 * 1024);
    let (status, detail) = h
        .api("api/run", Some(json!({"id":"legacy-63","slot":63})))
        .await;
    assert_eq!(status, 200);
    assert_eq!(
        detail["run"]["attempts"][0]["answer"]
            .as_str()
            .unwrap()
            .len(),
        100_000
    );
    assert_eq!(detail["run"]["report"]["html"], "<svg>drawing</svg>");
    assert!(detail["run"]["identity"].is_null());
    assert_eq!(h.records, original);
    assert_eq!(
        h.api("api/run", Some(json!({"id":"overwritten","slot":63})))
            .await
            .0,
        400
    );
    assert_eq!(
        h.api("api/run", Some(json!({"id":"legacy-63","slot":1200})))
            .await
            .0,
        400
    );
    assert!(h.requests.is_empty());

    let (status, body) = h.api("api/start", Some(start())).await;
    assert_eq!(status, 200);
    assert_eq!(body["run"]["slot"], 64);
    assert_eq!(body["run"]["account_email"], "us-east@example.invalid");
    assert_eq!(body["run"]["account_plan"], "pro");
    assert_eq!(h.records.get("1"), original.get("1"));
    assert_eq!(h.records["catalog"].0["slots"], json!([64]));
    let (_, after) = h.api("api/history", None).await;
    assert_eq!(after["runs"].as_array().unwrap().len(), 65);
    for (key, value) in original {
        assert_eq!(h.records.get(&key), Some(&value));
    }
    let mut cursor = Some(0);
    let mut paged = Vec::new();
    while let Some(offset) = cursor {
        let (status, page) = h.api("api/history", Some(json!({"cursor":offset}))).await;
        assert_eq!(status, 200);
        assert!(serde_json::to_vec(&page).unwrap().len() < 1024 * 1024);
        paged.extend(
            page["runs"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v["id"].clone()),
        );
        cursor = page["next"].as_u64();
    }
    assert_eq!(paged.len(), 65);
}

#[tokio::test]
async fn retention_reuses_only_the_current_account_and_kind_when_full() {
    let mut h = Harness::new(WireMode::Json).await;
    for slot in 0..20 {
        h.records.insert(slot.to_string(), (json!({"id":format!("old-{slot}"),"slot":slot,"created_at":slot,"account_id":"a","kind":"candy","status":"completed","attempts":[]}), 1));
    }
    h.records.insert("20".into(), (json!({"id":"other","slot":20,"created_at":0,"account_id":"other","kind":"candy","status":"completed","attempts":[]}), 2));
    let before_other = h.records["20"].clone();
    let (status, body) = h.api("api/start", Some(start())).await;
    assert_eq!(status, 200);
    assert_eq!(body["run"]["slot"], 0);
    assert_eq!(h.records["20"], before_other);
    assert_eq!(h.records.len(), 21);
}

#[tokio::test]
async fn quota_error_does_not_remove_existing_history() {
    let mut h = Harness::new(WireMode::Json).await;
    h.records.insert("0".into(), (json!({"id":"saved","slot":0,"created_at":1,"account_id":"a","kind":"candy","status":"completed","attempts":[]}), 1));
    let before = h.records.clone();
    h.fail_state_put = true;
    let (status, response) = h.api("api/start", Some(start())).await;
    assert_eq!(status, 400);
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("历史存储空间已满")
    );
    assert_eq!(h.records, before);
    assert!(h.requests.is_empty());
}

#[tokio::test]
async fn short_parent_budget_saves_failure_without_submitting_model() {
    let mut h = Harness::new(WireMode::Json).await;
    let (_, body) = h.api("api/start", Some(start())).await;
    let identity = json!({"id":body["run"]["id"],"slot":body["run"]["slot"]});
    h.timeout_ms = 5_000;
    let (status, body) = h.api("api/step", Some(identity.clone())).await;
    assert_eq!(status, 200);
    assert_eq!(body["run"]["status"], "completed");
    assert_eq!(body["run"]["report"]["valid"], 0);
    assert!(
        body["run"]["attempts"][0]["error"]
            .as_str()
            .unwrap()
            .contains("时间不足")
    );
    assert!(h.requests.is_empty());
    let (_, saved) = h.api("api/run", Some(identity)).await;
    assert_eq!(saved["run"]["attempts"][0]["status"], "failed");
}

#[tokio::test]
async fn model_deadline_includes_establishment_and_preserves_failure() {
    // 虚拟时间只作用于当前进程，实际归档进程由其他协议用例覆盖
    for establish_timeout in [true, false] {
        let mut h = Harness::connect(WireMode::Json, None).await;
        h.end = false;
        h.delays.insert(
            "host.model.execute_stream",
            (if establish_timeout { 121 } else { 70 }, !establish_timeout),
        );
        if !establish_timeout {
            h.delays.insert("host.model.stream_read", (60, false));
        }
        let (_, body) = h.api("api/start", Some(start())).await;
        let identity = json!({"id":body["run"]["id"],"slot":body["run"]["slot"]});
        let (status, body) = h.api("api/step", Some(identity.clone())).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["run"]["status"], "completed");
        assert_eq!(body["run"]["report"]["valid"], 0);
        assert!(
            body["run"]["attempts"][0]["error"]
                .as_str()
                .unwrap()
                .contains("超时")
        );
        assert_eq!(h.stream_closes, usize::from(!establish_timeout));
        if !establish_timeout {
            assert_eq!(body["run"]["attempts"][0]["request_id"], "request-1");
        }
        assert_eq!(h.api("api/step", Some(identity.clone())).await.0, 400);
        assert_eq!(h.requests.len(), 1);
        let (_, saved) = h.api("api/run", Some(identity)).await;
        assert_eq!(saved["run"]["attempts"][0]["status"], "failed");
    }
}

#[tokio::test]
async fn background_drawing_survives_the_browser_deadline_and_reports_its_own_timeout() {
    for (kind, effort, seconds) in [
        ("pelican", "high", 599),
        ("pelican", "xhigh", 601),
        ("donald", "xhigh", 599),
        ("donald", "high", 601),
    ] {
        let mut h = Harness::connect(WireMode::RawWebSocket, None).await;
        let mut request = start();
        request["kind"] = json!(kind);
        request["effort"] = json!(effort);
        let (_, body) = h.api("api/start", Some(request)).await;
        let identity = json!({"id":body["run"]["id"],"slot":body["run"]["slot"]});
        let batch = json!({"runs":[identity]});
        h.answer = r#"<!doctype html><html><body><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M1 1L2 2"/></svg></body></html>"#;
        h.end = seconds < 600;
        h.delays.insert("host.model.stream_read", (seconds, h.end));
        let (status, body) = h.api("api/draw", Some(batch.clone())).await;
        assert_eq!(status, 200, "{body}");
        assert_eq!(body["results"][0]["status"], "running");
        let (_, result) = h.api("api/draw-status", Some(batch)).await;
        let summary = &result["results"][0]["summary"];
        assert_eq!(summary["status"], "completed");
        assert_eq!(summary["attempts"][0]["request_id"], "request-1");
        assert_eq!(summary["has_drawing"], h.end);
        let (_, full) = h.api("api/run", Some(identity.clone())).await;
        if h.end {
            assert!(
                full["run"]["report"]["html"]
                    .as_str()
                    .unwrap()
                    .contains("M1 1L2 2")
            );
        } else {
            let error = &summary["report"]["error"];
            assert_eq!(error, "模型请求超时（等待 600 秒）");
            assert_eq!(*error, full["run"]["attempts"][0]["error"]);
            assert_eq!(h.stream_closes, 1);
        }
        assert_eq!(h.api("api/step", Some(identity)).await.0, 400);
        assert_eq!(h.requests.len(), 1);
        assert_eq!(h.requests[0].1["reasoning"]["effort"], effort);
    }
}

#[tokio::test]
async fn drawing_stream_envelopes_do_not_count_as_saved_answer_bytes() {
    for (kind, mode) in [
        ("pelican", WireMode::WebSocket),
        ("pelican", WireMode::Sse),
        ("candy", WireMode::RawWebSocket),
    ] {
        let mut h = Harness::new(mode).await;
        let mut request = start();
        request["kind"] = json!(kind);
        let (_, body) = h.api("api/start", Some(request)).await;
        let identity = json!({"id":body["run"]["id"],"slot":body["run"]["slot"]});
        h.answer = "<svg><title>complete</title></svg>";
        h.delta_batches = 48;
        let (_, body) = h.api("api/step", Some(identity)).await;
        let run = &body["run"];
        assert_eq!(h.requests.len(), 1);
        if kind == "pelican" {
            assert_eq!(run["report"]["html"], h.answer);
            assert_eq!(run["attempts"][0]["status"], "completed");
            assert_eq!(h.stream_closes, 0);
        } else {
            assert_eq!(run["attempts"][0]["error"], "模型响应超过 4 MiB");
            assert_eq!(h.stream_closes, 1);
        }
    }
}

#[tokio::test]
async fn failed_drawing_is_not_scored_and_format_is_distinct_from_storage() {
    let mut h = Harness::new(WireMode::WebSocket).await;
    for (kind, fail, answer, expected) in [
        ("pelican", true, "", "上游模型返回失败或不完整响应"),
        ("donald", true, "", "上游模型返回失败或不完整响应"),
        ("pelican", false, "missing", "绘图回答缺少 HTML/SVG"),
        ("pelican", false, "large", ""),
        ("pelican", false, "oversize", "绘图回答超过 256 KiB"),
    ] {
        let mut request = start();
        request["kind"] = json!(kind);
        let (_, body) = h.api("api/start", Some(request)).await;
        let identity = json!({"id":body["run"]["id"],"slot":body["run"]["slot"]});
        h.fail = fail;
        h.answer = answer;
        if matches!(answer, "large" | "oversize") {
            let text = format!(
                "<svg>{}</svg>",
                " ".repeat(if answer == "large" { 140_000 } else { 262_144 })
            );
            h.event = Some(
                json!({"type":"response.completed","response":{"status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":text}]}]}}),
            );
        }
        let (_, body) = h.api("api/steps", Some(json!({"runs":[identity]}))).await;
        let r = &body["results"][0]["summary"];
        let (_, full) = h.api("api/run", Some(identity)).await;
        if expected.is_empty() {
            assert_eq!(r["has_drawing"], true);
            assert!(r["attempts"][0]["storage_note"].is_string());
            assert_eq!(
                full["run"]["report"]["html"].as_str().unwrap().len(),
                140_011
            );
        } else {
            assert!(
                r["report"]["error"].as_str().unwrap().starts_with(expected),
                "{r}"
            );
            assert_eq!(r["report"], full["run"]["report"]);
            if fail || answer == "oversize" {
                assert_eq!(r["attempts"][0]["status"], "failed");
                assert_eq!(r["report"]["error"], r["attempts"][0]["error"]);
            }
        }
    }
}

#[tokio::test]
async fn key_scope_is_checked_before_start_and_batches_are_bounded() {
    let mut h = Harness::new(WireMode::Json).await;
    let mut denied = account();
    denied["account_id"] = json!("restricted");
    h.accounts.push(denied);
    let (status, body) = h.api("api/models", Some(json!({"key_id":"k"}))).await;
    assert_eq!(status, 200);
    assert_eq!(body["allowed_accounts"], json!(["a"]));
    let mut req = start();
    req["account_id"] = json!("restricted");
    assert_eq!(h.api("api/start", Some(req)).await.0, 403);
    assert!(h.records.is_empty());
    let (_, body) = h.api("api/start", Some(start())).await;
    assert!(body["run"]["id"].is_string());
    assert!(body["run"]["identity"].is_null());
    assert!(body["run"]["credential_revision"].is_null());
    let slot = body["run"]["slot"].as_u64().unwrap();
    let identity = json!({"id":body["run"]["id"],"slot":slot});
    let mut saved = h.records[&slot.to_string()].0.clone();
    saved["account_id"] = json!("restricted");
    h.records.insert(slot.to_string(), (saved.clone(), 2));
    assert_eq!(h.api("api/step", Some(identity)).await.0, 403);
    assert_eq!(h.records[&slot.to_string()].0, saved);
    let ids: Vec<_> = (0..17).map(|slot| json!({"id":"x","slot":slot})).collect();
    for runs in [json!([ids[0], ids[0]]), json!(ids)] {
        assert_eq!(h.api("api/steps", Some(json!({"runs":runs}))).await.0, 400);
    }
    assert!(h.requests.is_empty());
}

#[tokio::test]
async fn probes_are_single_billed_requests_with_persisted_signals() {
    let mut h = Harness::new(WireMode::Sse).await;
    let mut q = start();
    q["kind"] = json!("top_p");
    q["model"] = json!("gpt-6.3-astra");
    q["runs"] = json!(2);
    assert_eq!(h.api("api/start", Some(q.clone())).await.0, 400);
    q["runs"] = json!(1);
    q["model"] = json!("unlisted-model");
    assert_eq!(h.api("api/start", Some(q.clone())).await.0, 400);
    assert!(h.requests.is_empty());

    q["model"] = json!("gpt-6.3-astra");
    for (kind, answer, event, expected) in [
        (
            "top_p",
            "",
            Some(
                json!({"type":"response.completed","response":{"status":"completed","top_p":0.98}}),
            ),
            "hit",
        ),
        ("top_p", "top_p=0.98", None, "unknown"),
        ("audio", "  NONE\n", None, "hit"),
        ("audio", "Audio", None, "clear"),
        ("audio", "NONE or AUDIO", None, "unknown"),
        (
            "audio",
            "",
            Some(json!({"type":"error","error":{"code":"audio_too_short"}})),
            "clear",
        ),
        (
            "audio",
            "",
            Some(
                json!({"type":"response.failed","response":{"error":{"code":"audio_input_not_supported"}}}),
            ),
            "hit",
        ),
        (
            "audio",
            "",
            Some(
                json!({"type":"response.incomplete","response":{"error":{"code":"audio_input_not_supported"}}}),
            ),
            "unknown",
        ),
    ] {
        let before = h.requests.len();
        q["kind"] = json!(kind);
        h.answer = answer;
        h.event = event.clone();
        let (status, body) = h.api("api/start", Some(q.clone())).await;
        assert_eq!(status, 200, "{body}");
        let run = &body["run"];
        assert_eq!(run["jobs"].as_array().unwrap().len(), 1);
        let id = json!({"id":run["id"],"slot":run["slot"]});
        let (status, result) = h.api("api/step", Some(id.clone())).await;
        assert_eq!(status, 200, "{result}");
        let run = &result["run"];
        assert_eq!(run["status"], "completed");
        assert_eq!(run["report"]["signal"], expected, "{run}");
        assert_eq!(run["attempts"][0]["request_id"], "request-1");
        assert!(run["attempts"][0]["correct"].is_null());
        let request = &h.requests[before].1;
        assert_eq!(request["model"], q["model"]);
        assert!(request.get("top_p").is_none());
        if kind == "audio" {
            assert_eq!(request["input"][0]["content"][0]["type"], "input_audio");
            assert_eq!(run["effort"], "none");
            if expected == "unknown" && event.is_some() {
                assert_eq!(run["attempts"][0]["status"], "failed");
                assert!(run["report"]["error"].is_string());
            }
        } else if expected == "hit" {
            assert_eq!(run["report"]["top_p"], 0.98);
            assert_eq!(run["report"]["source"], "response.completed");
            assert_eq!(run["effort"], "low");
        }
        let (_, saved) = h.api("api/run", Some(id.clone())).await;
        assert_eq!(saved["run"]["report"], run["report"]);
        assert_eq!(h.api("api/step", Some(id)).await.0, 400);
        assert_eq!(h.requests.len(), before + 1);
    }
}

#[tokio::test]
async fn fingerprint_report_preserves_the_scoring_bank_and_sample_count() {
    let samples: Value = serde_json::from_str(include_str!(
        "../../engine/testdata/lm-detector-golden.json"
    ))
    .unwrap();
    let text = &samples[0]["outputs"][0]["text"];
    for valid in [2, 3] {
        let mut h = Harness::new(WireMode::RawWebSocket).await;
        let mut q = start();
        q["kind"] = json!("fingerprint");
        q["effort"] = json!("none");
        let (status, body) = h.api("api/start", Some(q)).await;
        assert_eq!(status, 200, "{body}");
        let run = &body["run"];
        assert_eq!(run["jobs"].as_array().unwrap().len(), 3);
        let id = json!({"id":run["id"],"slot":run["slot"]});
        for i in 0..3 {
            if i < valid {
                h.event = Some(json!({"type":"response.completed","response":{
                    "status":"completed","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":text}]}]
                }}));
            } else {
                h.fail = true;
            }
            let (status, body) = h.api("api/step", Some(id.clone())).await;
            assert_eq!(status, 200, "{body}");
            assert_eq!(body["run"]["attempts"].as_array().unwrap().len(), i + 1);
        }
        let (_, body) = h.api("api/run", Some(id)).await;
        let report = &body["run"]["report"];
        assert_eq!(report["detector_candidates"], 90);
        assert!(
            report["detector_revision"]
                .as_str()
                .unwrap()
                .starts_with("sha256:")
        );
        assert!(report["detector_built_at"].is_string());
        let (_, list) = h.api("api/history", Some(json!({"cursor":0}))).await;
        let attr = &list["runs"][0]["report"]["attribution"];
        assert!(attr["results"].is_null());
        assert_eq!(attr["used_outputs"], valid);
        let result = &report["attribution"];
        assert_eq!(result["used_outputs"], valid);
        assert_eq!(result["results"].as_array().unwrap().len(), 90);
        assert_eq!(result["probability"].is_number(), valid == 3);
        if valid < 3 {
            assert_eq!(result["decision"], "partial");
        }
        assert_eq!(h.requests.len(), 3);
    }
}
