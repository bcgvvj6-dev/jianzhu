// 「笺注」Rust 侧：官方插件 + 少量平台/文件命令（见 commands/mod.rs 的分工说明）。
mod commands;
// 同步（P4）：WebDAV 传输 + 系统钥匙串。合并逻辑全在前端 core（D-113）。
mod sync;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_fs::init())
    // 驱动由 Cargo feature `sqlite` 决定（plugin-sql 2.x 起没有 add_plugin）
    .plugin(tauri_plugin_sql::Builder::default().build())
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .invoke_handler(tauri::generate_handler![
      commands::platform::platform_info,
      commands::library::file_stat,
      commands::library::read_head,
      sync::webdav::webdav_request,
      sync::secret::secret_set,
      sync::secret::secret_get,
      sync::secret::secret_delete,
    ])
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
