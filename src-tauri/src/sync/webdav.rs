//! WebDAV 传输：四个动词（GET / PUT / DELETE / PROPFIND），响应体原样回传。
//!
//! 为什么只要四个：同步的状态面是「写小 JSON 包 + 读别人写的包 + 列目录」。
//! MKCOL（建目录）由前端先试 PUT、失败再补建，避免在 Rust 侧猜服务器脾气。
//! 真正的解析（multistatus → 文件名列表）在前端 `core/webdavXml.ts`，可单测。

use std::sync::OnceLock;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::command;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WebdavRequest {
    method: String,
    url: String,
    username: Option<String>,
    /// 只在这一次请求里用：不落盘、不打印
    password: Option<String>,
    body: Option<String>,
    headers: Option<std::collections::HashMap<String, String>>,
}

#[derive(Debug, Serialize)]
pub struct WebdavResponse {
    status: u16,
    body: String,
}

/// 连接池复用：每次同步十几个请求，重建 client 会白付 TLS 握手
fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(15))
                // 整请求上限：WebDAV 服务器卡住时不能让「立即同步」永远转圈
                .timeout(Duration::from_secs(60))
                .user_agent("Jianzhu/0.1 (WebDAV sync)")
                .build()
                .map_err(|e| format!("HTTP 客户端初始化失败：{e}"))
        })
        .as_ref()
        .map_err(|e| e.clone())
}

#[command]
pub async fn webdav_request(request: WebdavRequest) -> Result<WebdavResponse, String> {
    let method = match request.method.to_ascii_uppercase().as_str() {
        "GET" => reqwest::Method::GET,
        "PUT" => reqwest::Method::PUT,
        "DELETE" => reqwest::Method::DELETE,
        "PROPFIND" => reqwest::Method::from_bytes(b"PROPFIND").map_err(|e| e.to_string())?,
        other => return Err(format!("不支持的 WebDAV 方法：{other}")),
    };

    let mut builder = client()?.request(method, &request.url);
    if let (Some(user), Some(pass)) = (request.username.as_deref(), request.password.as_deref()) {
        builder = builder.basic_auth(user, Some(pass));
    }
    if let Some(headers) = request.headers {
        for (name, value) in headers {
            builder = builder.header(name, value);
        }
    }
    if let Some(body) = request.body {
        builder = builder.body(body);
    }

    let response = builder
        .send()
        .await
        .map_err(|e| describe_error(&e))?;
    let status = response.status().as_u16();
    // 错误体也要读回来：WebDAV 的报错正文（「文件夹不存在」等）是排错的第一线索
    let body = response.text().await.map_err(|e| describe_error(&e))?;
    Ok(WebdavResponse { status, body })
}

/// 把 reqwest 的错误翻成人能读的一句话。**不拼 URL 里的用户信息**，
/// 也不打印请求头（里面可能有 Authorization）。
fn describe_error(err: &reqwest::Error) -> String {
    if err.is_timeout() {
        return "请求超时：服务器没有在 60 秒内响应".to_string();
    }
    if err.is_connect() {
        return "连不上服务器：请检查地址、网络，以及是否需要用 https".to_string();
    }
    if err.is_builder() {
        return format!("请求地址不合法：{err}");
    }
    format!("网络错误：{err}")
}
