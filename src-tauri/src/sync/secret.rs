//! 凭证：WebDAV 密码只进系统钥匙串（方案 §9.4）。
//!
//! Windows 走凭据管理（`windows-native`），macOS 走 Keychain（`apple-native`），
//! Linux 走 Secret Service（`linux-native`）。
//!
//! **Android 尚未接入**：`keyring` 3.x 没有 Android 后端，需要一层约 40 行 Kotlin
//! 的 Keystore 桥（与分享接收同一个 Activity）。在那之前，Android 上这几个命令
//! 明确报「未实现」，而不是静默把密码写进 SQLite —— 宁可让用户每次重输，
//! 也不把密码存进明文库（B-091）。

use tauri::command;

#[cfg(not(target_os = "android"))]
fn entry(service: &str, key: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new(service, key).map_err(|e| format!("打不开系统钥匙串：{e}"))
}

#[command]
pub fn secret_set(service: String, key: String, value: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _ = (&service, &key, &value);
        Err("Android 钥匙串尚未接入（B-091）：本次会话请留在内存里，不要落库".to_string())
    }
    #[cfg(not(target_os = "android"))]
    {
        entry(&service, &key)?
            .set_password(&value)
            .map_err(|e| format!("写入钥匙串失败：{e}"))
    }
}

#[command]
pub fn secret_get(service: String, key: String) -> Result<Option<String>, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (&service, &key);
        // 未接入不是错误：当成「本机没存过」，让上层退化成「这次不自动填密码」
        Ok(None)
    }
    #[cfg(not(target_os = "android"))]
    {
        match entry(&service, &key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            // 没有这条记录是正常状态，不当错误往上抛
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(format!("读取钥匙串失败：{e}")),
        }
    }
}

#[command]
pub fn secret_delete(service: String, key: String) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let _ = (&service, &key);
        Ok(())
    }
    #[cfg(not(target_os = "android"))]
    {
        match entry(&service, &key)?.delete_credential() {
            Ok(()) => Ok(()),
            Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("清除钥匙串记录失败：{e}")),
        }
    }
}
