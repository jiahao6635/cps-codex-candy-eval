# Codex 能力测试 v0.2.0 验证记录

验证日期为 2026-12-28。宿主为官方 macOS ARM64 [CPS 3.70.0](https://github.com/zyycn/codex-proxy-rs/releases/tag/v3.70.0)，SDK、打包 CLI 固定在 `e110812fe1b6726459ce709ec11e7cb4f59c9643`。管理页面沿用 bridge v2，插件进程使用 RPC v9。

## 覆盖范围

| 验证项 | 结果 |
| --- | --- |
| 旧实例升级 | 在隔离的 CPS 3.69.0 中用 0.1.9 创建糖果题历史。同库切到 3.70.0 后旧 RPC v7 包提示协议不兼容。上传 0.2.0 并切换原实例，启用成功，可读取原记录 |
| 真实宿主和模拟上游 | 通过本机 PostgreSQL、Redis 和 HTTP 模拟服务运行六种测试，验证结果、历史、原文与一次性附件。重复下载被拒绝。未连接真实模型 |
| 账号与计量 | 两个测试账号中只有一个落在所选 Key 的授权范围。页面禁用另一账号，直接发起该账号的测试返回 403，模拟上游没有收到推理请求 |
| 音频及采样 | 检查 AUDIO、NONE、音频过短、不支持音频和普通请求失败。检查 top_p 为 1、0.98、其他值或缺失的处理以及非目标模型仅记录 |
| 指纹 | 90 个候选、12 组官方对照样本、4 组旧版输入回归。测试完整三题出概率和两题有效只排名。完整排名在详情按需读取 |
| Rust | 格式检查、Clippy、8 项单元测试和 12 项 RPC 集成测试。macOS 包内可执行文件另跑协议回归，虚拟时钟超时用例固定在测试进程内执行 |
| Go | 两个包通过 `go test -race ./...` 及 `go vet ./...`。指纹内核与数据可由同一上游版本重建 |
| 浏览器 | Playwright 覆盖选择、筛选、隐藏账号排除、并发上限、暂停与续测、权限变化、历史分页、报告、绘图隔离、键盘、明暗主题和减少动态效果。覆盖 320px 手机窄屏和横屏 |
| CPS 内嵌页面 | 在 1440、1024、768 和 390 像素的宿主窗口打开沙箱页面，验证资源装配、Key 授权、实际按钮、历史报告及布局 |
| 安装包 | 两个平台均校验清单、RPC 版本、资源哈希、二进制格式、执行位与归档 SHA-256。Linux 仅交叉构建和静态检查 |

## CPS 3.70.0-rc.3 兼容构建

同日使用官方 macOS ARM64 宿主 [3.70.0-rc.3](https://github.com/zyycn/codex-proxy-rs/tree/b55c84cc09514687134e5ab42fb395e0614f6346) 验证 v0.2.0-rc.3。这个包使用 RPC v7 和 management v2，清单精确匹配该预发布版。正式版和兼容版都通过 8 项单元测试及 12 项协议测试。RPC v7 单次读取限制为 256 KiB，整次响应上限仍为 4 MiB。

在隔离的 PostgreSQL 和 Redis 上从 v0.1.9 升级、切回 v0.1.9、再次升级。每次均复核两条测试记录在数据库和插件接口中的内容，原记录及状态版本保持一致。切回 v0.1.9 时旧包需要确认预发布宿主兼容提示。六种测试使用模拟上游，已验证授权拒绝、探测异常分类、一次性附件和四种窗口宽度的宿主内嵌页面。

## 使用边界

模拟账号及响应只用于验证请求流程和判定逻辑。未验证实际上游计费、不同提供商对探测输入的处理、生产并发和多节点部署。账号并发去重在单个插件进程内生效。浏览器发起的手动测试不会修改账号或触发自动处置。

复现构建、浏览器回归与指纹数据更新请参阅 [README](README.md) 和 [指纹库说明](engine/internal/fingerprint/data/README.md)。升级验证应保留旧实例和数据库，使用模拟上游。只上传与宿主架构一致的安装包。


## 页面预览

以下截图使用隔离宿主或模拟桥内的测试账号，结果均为模拟数据。

[宿主内的账号检测](docs/screenshots/cps-3.70-overview.png) · [移动端](docs/screenshots/cps-3.70-mobile.png) · [指纹报告](docs/screenshots/fingerprint-report.png) · [检测历史](docs/screenshots/history.png)

## 本地归档校验值

```text
e3a8ee28da4eb27d7795a89468fe0be6ffbaeff17847f312d3fc3a0bbda18474  local.codex-candy-eval-0.2.0-aarch64-apple-darwin.tar.gz
70cfff0d335ef660d03eb8dea202804497f8cd02d78f5e58bcdf149941998972  local.codex-candy-eval-0.2.0-x86_64-unknown-linux-gnu.tar.gz
8df9da2f7843335efc62955bc8026d592bf4299b1064d8f50e8e6c2886106b4c  local.codex-candy-eval-0.2.0-rc.3-aarch64-apple-darwin.tar.gz
84d2dd0d7824d68cc575e28ff2966743168a84758582a37962776798656c9cea  local.codex-candy-eval-0.2.0-rc.3-x86_64-unknown-linux-gnu.tar.gz
```
