# Android：工程、签名、分享接收与返回键

`src-tauri/gen/android` 已生成并入库，`MainActivity.kt` 与两个 intent-filter 已合并，release APK 已实际打包并签名。真机安装与第 5 节验证清单仍待实测。

## 0. 构建环境

| 项 | 要求 |
|---|---|
| JDK | 17 或 21（Gradle 用 21；JDK 26 会报 unsupported class file） |
| Android SDK | platform-tools / `platforms;android-36` / `build-tools;36.0.0` |
| NDK | 26.x 或 27.x |
| Rust | 1.92+，需装四个 android target |
| 构建目录 | **必须是纯 ASCII 路径**，见下 |

**中文路径是硬坑**：NDK 的 `ld.lld` 按 ANSI 解析参数，路径里有中文会被读成乱码并报 `unspecified system_category error`。因此 `RUSTUP_HOME`、`CARGO_HOME` 与构建目录都要落在 ASCII 路径上。`tauri.settings.gradle` 里的 `projectDir` 取自 cargo registry 的实际路径，搬过 `CARGO_HOME` 后要让它重新生成一次（跑一遍 `tauri android build` 即可覆盖）。

```bash
export RUSTUP_HOME='C:\rust\.rustup'
export CARGO_HOME='C:\rust\.cargo'
export ANDROID_HOME='C:\Android\Sdk'
export NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"
export JAVA_HOME='C:\Java\jdk-21'

npx tauri android build --apk --target aarch64          # release（需签名，见第 2 节）
npx tauri android build --apk --debug --target aarch64  # debug（自带调试签名）
```

## 1. 工程生成与已做的改动

`npx tauri android init` 已执行，`src-tauri/gen/android/` 已入库（`.gradle/`、`build/`、`app/build/`、`*.jks`、`keystore.properties` 已忽略）。

已手工改动三处，**重新 init 会覆盖，需要重做**：

1. `app/build.gradle.kts`：`compileSdk` / `targetSdk` 由模板的 **37 改成 36**——SDK 仓库（含 canary 通道）没有 `platforms;android-37`，`sdkmanager` 直接报 `Failed to find package`。
2. `app/src/main/java/com/jianzhu/app/MainActivity.kt`：换成 `src-tauri/android/MainActivity.kt`（分享接收）。**注意不要 import `app.tauri.TauriActivity`**——该类由 CLI 生成在应用自己的包（`.../generated/TauriActivity.kt`，包名与 MainActivity 相同），写了 import 会 `Unresolved reference`。
3. `app/src/main/res/values/strings.xml`：`app_name` / `main_activity_title` 改成「笺注」，否则桌面图标显示 productName 的 `Jianzhu`。

分享接收的 intent-filter 见 `src-tauri/android/AndroidManifest.intent-filter.xml`，已合入 `app/src/main/AndroidManifest.xml` 的 `<activity android:name=".MainActivity">` 内，与 LAUNCHER 并列；依赖 `android:launchMode="singleTask"`（模板默认有），否则应用在前台时再分享不会触发 `onNewIntent`。不需要任何存储权限：分享进来的是 `content://` 临时授权，复制后即失效。

## 2. 签名

`src-tauri/gen/android/jianzhu-release.jks` 与 `keystore.properties` 需自行生成，两者都**不要提交**（已在 `.gitignore`）；口令与别名只存在 `keystore.properties` 的 `storePassword` / `keyAlias` / `keyPassword` 三项里，文档与代码都不写明文。

```bash
keytool -genkeypair -v -keystore jianzhu-release.jks -alias jianzhu \
  -keyalg RSA -keysize 2048 -validity 10000
```

`app/build.gradle.kts` 顶部读这个文件（`file("../keystore.properties")`，相对的是 `app/` 目录）并算一个 `hasKeystore`：

- 有 → `signingConfigs { create("release") }` 挂到 release，产出已签名 APK；
- 没有（换了机器 / 新克隆）→ 不声明也不引用，照常出 `*-unsigned.apk`，不会因为缺私钥而构建失败。

顺序仍然敏感：`signingConfigs` 必须在 `buildTypes` **之前**，放后面会报 `SigningConfig with name 'release' not found`。

产出的 `app-universal-release.apk` 用 `apksigner verify` 应显示 `Verified using v2 scheme: true`。

## 3. 数据通路

```
分享 / 打开 PDF、DOCX
  → MainActivity 复制到 filesDir/shared-inbox/{时间戳}-{原名}
  → 前端 Home 在启动、visibilitychange、focus 时调用 Platform.takeSharedFiles()
  → 读成字节 + 删除收件箱文件
  → 走与「导入」完全相同的 importFiles（sha256 去重、复制进 library/{id}/）
```

`filesDir` 即 Tauri 的 `$APPDATA`，所以前端只需 `readDir('shared-inbox', { baseDir: AppData })`，无需自定义 Rust 命令，也不破坏「原生能力只在 `src/platform/tauri.ts`」的约定。

失败处理：复制失败静默忽略（不阻断启动）；单个文件读失败只跳过该文件；收件箱不存在时返回空数组（桌面端每次 focus 都会走到这里，无副作用）。

## 4. 返回键

不写原生代码：用 Tauri 核心的 `onBackButtonPress`（`@tauri-apps/api/app`），在 `src/platform/tauri.ts` 收口。

- 阅读器（含词典页）→ 回书架，事件被消费；
- 书架 → 不消费，调用 `exit(0)` 退出应用（与系统预期一致）。

## 5. 验证清单（需真机）

- [ ] 文件管理器长按 PDF → 分享到「笺注」→ 应用启动并导入成功
- [ ] 应用已在前台时再分享一本 → 不走重启，直接新增书籍
- [ ] 分享 DOCX 同样可用
- [ ] 分享非 PDF/DOCX 文件 → 无反应，不崩溃
- [ ] 阅读器按返回 → 回书架；书架按返回 → 退出
- [ ] 导入后 `filesDir/shared-inbox` 为空（不重复导入）
- [ ] 源文件 SHA-256 前后不变
