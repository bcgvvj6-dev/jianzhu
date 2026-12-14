// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Windows 入口；Android 由 lib.rs 的 mobile_entry_point 承接。
fn main() {
  jianzhu_lib::run();
}
