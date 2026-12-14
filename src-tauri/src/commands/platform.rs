//! 平台差异命令：把「编译期就知道的事实」交给前端，避免前端按 UA 猜。
//!
//! 为什么需要：前端要区分 Windows 与 Android 来决定快捷键提示、拖放能力、
//! 文件选择器用法。用 navigator.userAgent 猜在 Tauri WebView 里并不可靠
//! （Android WebView 的 UA 会带 Chrome 版本，桌面 WebView2 也带），
//! 编译期常量才是准的。

use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct PlatformInfo {
    /// windows / linux / macos / android / ios
    pub os: &'static str,
    /// x86_64 / aarch64 …
    pub arch: &'static str,
    pub family: &'static str,
    /// 应用版本（取自 Cargo.toml）
    pub app_version: &'static str,
}

#[tauri::command]
pub fn platform_info() -> PlatformInfo {
    PlatformInfo {
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        family: std::env::consts::FAMILY,
        app_version: env!("CARGO_PKG_VERSION"),
    }
}
