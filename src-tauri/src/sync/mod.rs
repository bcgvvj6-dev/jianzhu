//! 同步（P4）：只做「网络」与「钥匙串」两件事。
//!
//! 分工（方案 §9.2 / §9.4）：
//! - **Rust**：发 WebDAV 请求（要绕开 WebView 的 CORS，也要能带 Basic 认证）；
//!   把密码放进系统钥匙串（不进 SQLite、不进 IPC 回包、不进日志）。
//! - **前端**：包里装什么、怎么合并、什么时候推 —— 全在 `src/core/sync*.ts`，
//!   纯函数可单测。这里刻意**不解析 multistatus XML**，只把响应体原样回给前端。
//!
//! 为什么不用 `tauri-plugin-http`：它的 `fetch` 会走 WebView 的 CORS 规则，
//! 而 WebDAV 服务器（坚果云 / Nextcloud）不会给我们发 `Access-Control-Allow-*`。
//! 桌面与 Android 都必须在原生侧发请求，这也正好让密码不经过 WebView。

pub mod secret;
pub mod webdav;
