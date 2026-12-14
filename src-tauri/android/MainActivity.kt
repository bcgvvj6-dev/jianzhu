package com.jianzhu.app

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import java.io.File

/**
 * 「笺注」Android 入口：在官方模板基础上加「分享接收」。
 *
 * 用法：`npx tauri android init` 生成 gen/android 后，用本文件覆盖
 * gen/android/app/src/main/java/com/jianzhu/app/MainActivity.kt（包名随 identifier 变化），
 * 并按 AndroidManifest.intent-filter.xml 合入 intent-filter。
 *
 * 边界：只接收 PDF / DOCX；复制失败静默忽略（不阻断启动）；文件落在 filesDir/shared-inbox，
 * 前端 Home 启动或回到前台时取走并删除，导入流程与普通选择文件完全一致。
 *
 * 安全区（D-099）：edge-to-edge 保持开启，避让一律交给前端 CSS（--safe-*），
 * 原生层只调状态栏图标的明暗——这里加 padding 会和 CSS 叠成双倍空白。
 */
class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // 纸色界面：状态栏图标取深色，浅底上才看得见
    WindowCompat.getInsetsController(window, window.decorView).apply {
      isAppearanceLightStatusBars = true
      isAppearanceLightNavigationBars = true
    }
    copySharedFile(intent)
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    copySharedFile(intent)
  }

  private fun copySharedFile(intent: Intent?) {
    val uri: Uri = when (intent?.action) {
      Intent.ACTION_SEND -> sharedStreamOf(intent) ?: return
      Intent.ACTION_VIEW -> intent.data ?: return
      else -> return
    }
    val name = displayNameOf(uri) ?: "shared-${System.currentTimeMillis()}"
    if (!name.endsWith(".pdf", true) && !name.endsWith(".docx", true)) return
    val dir = File(filesDir, "shared-inbox").apply { mkdirs() }
    val target = File(dir, "${System.currentTimeMillis()}-$name")
    runCatching {
      contentResolver.openInputStream(uri)?.use { input ->
        target.outputStream().use { output -> input.copyTo(output) }
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun sharedStreamOf(intent: Intent): Uri? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      intent.getParcelableExtra(Intent.EXTRA_STREAM)
    }

  private fun displayNameOf(uri: Uri): String? = runCatching {
    contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
      if (cursor.moveToFirst()) cursor.getString(0) else null
    }
  }.getOrNull()
}
