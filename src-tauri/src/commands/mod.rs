//! Rust 端命令层：只做「重活」与「平台活」。
//!
//! 分工（D-100）：
//! - **前端**：渲染、交互、坐标计算、OCR WASM 调度、数据库语句（经 tauri-plugin-sql）。
//! - **Rust**：大文件流式处理、同步网络、密钥、平台 API、需要事务的多表写入。
//!
//! 为什么这里没有 `db/` 与 `sync/`：数据库迁移的唯一来源是
//! `src/platform/migrations.ts`（tauri-plugin-sql 按版本号执行，前端与浏览器回退共用
//! 同一份语句）。在 Rust 再建一个连接池会出现两个写入者、两份迁移版本号，是明确的
//! 错误方向；同步（P4）要引入 `reqwest_dav` / `keyring` 与状态机，届时再建 `sync/`，
//! 现在放空文件只是占位。
//!
//! 命令命名与前端 `invoke` 一一对应，参数用 camelCase（Tauri 2 会自动转换）。

pub mod library;
pub mod platform;
