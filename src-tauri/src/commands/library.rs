//! 文件相关命令：只读元信息与文件头。
//!
//! 为什么放 Rust：500MB 的影印 PDF 在 WebView 里读整份字节会直接 OOM，
//! 而导入只需要「大小 + 修改时间 + 前 8 个字节的魔数」。这三个都能用 `std::fs`
//! 常量内存拿到。

use serde::Serialize;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Serialize)]
pub struct FileStat {
    pub path: String,
    /// 字节数
    pub size: u64,
    /// 最后修改时间（Unix 毫秒）；取不到时为 0
    pub modified_ms: u64,
    pub is_file: bool,
}

/// 读取文件元信息。路径不存在或没有权限时返回可读的错误字符串，
/// 不 panic——导入流程要能把「文件被移走了」原样显示给用户。
#[tauri::command]
pub fn file_stat(path: String) -> Result<FileStat, String> {
    let p = Path::new(&path);
    let meta = std::fs::metadata(p).map_err(|e| format!("读取文件信息失败：{e}"))?;
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(FileStat {
        path,
        size: meta.len(),
        modified_ms,
        is_file: meta.is_file(),
    })
}

/// 读取文件开头若干字节（最多 64 字节）。用于导入前判定真实格式：
/// 扩展名可以骗人（把 docx 改名成 pdf），魔数不会。
#[tauri::command]
pub fn read_head(path: String, len: Option<usize>) -> Result<Vec<u8>, String> {
    let want = len.unwrap_or(8).clamp(1, 64);
    let mut file = File::open(&path).map_err(|e| format!("打开文件失败：{e}"))?;
    let mut buf = vec![0u8; want];
    let read = file.read(&mut buf).map_err(|e| format!("读取文件头失败：{e}"))?;
    buf.truncate(read);
    Ok(buf)
}
