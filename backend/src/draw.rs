//! A model stream belongs to its parent RPC. Hand off only explicit drawing submissions
//! to the next CPS maintenance call, never scan or replay stored runs.
use crate::{Action, Identity, Service, fault, history_summary, host, step};
use futures_util::future::join_all;
use gateway_plugin_sdk::{PluginFault, client::HostClient};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::sync::{Mutex, oneshot};

pub const MODEL_SECONDS: u64 = 600;
pub type Started = oneshot::Sender<Result<(), String>>;

#[derive(Default)]
pub struct Queue(Mutex<Vec<(Identity, Started)>>);

pub fn drawing(run: &Value) -> bool {
    matches!(run["kind"].as_str(), Some("pelican" | "donald"))
}

pub fn long_drawing(run: &Value) -> bool {
    drawing(run) && matches!(run["effort"].as_str(), Some("high" | "xhigh"))
}

async fn read(h: &HostClient, q: &Identity) -> Result<Value, PluginFault> {
    if q.slot >= crate::SLOTS {
        return Err(fault("历史槽位无效"));
    }
    let (run, _) = host::read(h, q.slot)
        .await?
        .ok_or_else(|| fault("历史记录不存在"))?;
    if run["id"] != q.id || !long_drawing(&run) {
        return Err(fault("请核对后台绘图轮次和推理强度"));
    }
    Ok(run)
}

impl Queue {
    pub async fn submit(&self, h: &HostClient, runs: Vec<Identity>) -> Result<Value, PluginFault> {
        for q in &runs {
            if read(h, q).await?["status"] != "ready" {
                return Err(fault("绘图已提交或结束，请查看历史记录"));
            }
        }
        let mut replies = Vec::new();
        {
            let mut queue = self
                .0
                .try_lock()
                .map_err(|_| fault("后台正在绘图，请稍后继续"))?;
            queue.retain(|(_, tx)| !tx.is_closed());
            if queue.len() + runs.len() > 16
                || runs
                    .iter()
                    .any(|q| queue.iter().any(|(p, _)| p.slot == q.slot))
            {
                return Err(fault("绘图轮次已排队或并发已满，请查看历史记录"));
            }
            for q in runs {
                let (tx, rx) = oneshot::channel();
                replies.push((q.id.clone(), rx));
                queue.push((q, tx));
            }
        }
        // CPS reconciles every 30s. A closed receiver invalidates a still-queued job.
        let results = join_all(replies.into_iter().map(|(id, rx)| async move {
            match tokio::time::timeout(Duration::from_secs(45), rx).await {
                Ok(Ok(Ok(()))) => json!({"id":id,"status":"running"}),
                Ok(Ok(Err(error))) => json!({"id":id,"error":error}),
                _ => json!({"id":id,"error":"后台未确认接收，请刷新历史核对请求状态"}),
            }
        }))
        .await;
        Ok(json!({"results":results}))
    }

    pub async fn process(&self, s: &Service, h: &HostClient) {
        // Hold the batch lock while running so another submission doesn't wait behind
        // a long drawing job. A restart drops the queue; the versioned running write
        // in step() guards against another caller executing the same run.
        let mut queue = self.0.lock().await;
        join_all(queue.drain(..).map(|(q, tx)| async move {
            if tx.is_closed() {
                return;
            }
            let mut started = Some(tx);
            if let Err(e) = step(s, h, q, Action::Draw(&mut started)).await
                && let Some(tx) = started
            {
                let _ = tx.send(Err(e.message));
            }
        }))
        .await;
    }
}

pub async fn status(h: &HostClient, runs: Vec<Identity>) -> Result<Value, PluginFault> {
    let mut results = Vec::new();
    for q in runs {
        results.push(match read(h, &q).await {
            Ok(run) if run["status"] == "running" => json!({"id":q.id,"status":"running"}),
            Ok(run) if run["status"] == "completed" => {
                json!({"id":q.id,"status":"completed","summary":history_summary(run)})
            }
            Ok(_) => json!({"id":q.id,"error":"绘图未在执行，请核对历史记录"}),
            Err(e) => json!({"id":q.id,"error":e.message}),
        });
    }
    Ok(json!({"results":results}))
}
