# 绘图超时与流式响应验证

2026-12-28 使用本地隔离的 CPS 3.70.0-rc.3、PostgreSQL、Redis 和模拟上游验证。插件版本为 v0.2.2-rc.3。正式版 v0.2.2 和兼容版共享业务逻辑，分别使用 RPC v9 和 v7。

| 测试 | 结果 |
|---|---|
| 绘图等待期限 | 虚拟时钟推进至 205 秒后正常生成预览。推进到 361 秒触发超时，报告和请求明细均保留超时原因与请求 ID，关闭未结束的流 |
| 请求失败与评分 | 请求失败时跳过绘图评分。测试覆盖无代码、超出保存上限、保留大图预览及不重复保存原文 |
| 历史兼容 | 旧记录的列表、历史和报告优先显示已保存的请求错误，不重写旧记录 |
| 长事件流 | 同一条响应持续 183 秒，4,216 条文本增量及其他事件合计 5,126,949 字节，最终 4,216 字节的 HTML 与原文完全一致。执行中和完成后再次提交均被拒绝 |
| 模拟 WebSocket 和 SSE | 两种传输的累计事件都超过 4 MiB，均从完成事件取得绘图。非绘图任务保留原累计限制 |
| 升级及浏览器 | 在同一测试实例从 v0.2.1-rc.3 升级，回退后再次升级，既有历史一致。嵌入式页面提交一次 high 绘图，轮询结束后可预览。六类测试及账号范围检查通过 |
| 打包 | 两种 RPC 构建均经过格式检查、Clippy、8 个 Rust 单元测试、15 个协议测试、Go 竞态检测与 vet。macOS ARM64 包另经原生进程验收，Linux x86_64 包完成交叉编译和归档校验 |

## 复核方法

按 [README](README.md) 构建并运行浏览器回归。在隔离宿主用仅授权测试账号的 Key 提交 high 原版绘图，确认后台接收后只发出状态查询。模拟上游返回一条 response.created、多条带额外元数据的 response.output_text.delta，最后在 response.completed 中返回含完整 SVG 的 HTML。检查原文、缩略图、放大预览和调用计数。对照组可在完成事件前中断上游，查看本轮请求失败原因。

上述测试验证请求流程和结果保存。实际生成时长取决于上游，绘图质量仍需人工判断。多节点维护任务调度未验证。

## 本地安装包 SHA-256

```text
dfabf93feae39712ea095037a2229539459d2a53936d0a77b9a3c65b915a4663  local.codex-candy-eval-0.2.2-aarch64-apple-darwin.tar.gz
53862b68a296967830da74611e1480b030e9d84c9540882ae8132e86d32f3eac  local.codex-candy-eval-0.2.2-rc.3-aarch64-apple-darwin.tar.gz
6b99a03c9b14e1c3c5d5533eab3790a670553efaec410465d6f542e0f3a55085  local.codex-candy-eval-0.2.2-rc.3-x86_64-unknown-linux-gnu.tar.gz
df8705e7da031e441d312c2eb5adf45b0f6dbf037c7442a0c4514bac033bd17a  local.codex-candy-eval-0.2.2-x86_64-unknown-linux-gnu.tar.gz
```
