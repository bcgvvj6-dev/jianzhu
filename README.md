<div align="center">

# 笺注 · Jianzhu

**面向古籍的本地优先阅读与批注工具**

读影印本、做训诂笔记、给扫描件补字——全部离线，不经过任何服务器。

![License: MIT](https://img.shields.io/badge/License-MIT-8b5e34.svg)

![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Android-4a6b5a.svg)

![Tauri](https://img.shields.io/badge/Tauri-2-24c8db.svg)

![React](https://img.shields.io/badge/React-18-61dafb.svg)

![Tests](https://img.shields.io/badge/tests-684%20passing-3f7d3f.svg)

[适合谁](#适合谁) · [功能](#功能) · [截图](#截图) · [安装](#安装) · [从源码构建](#从源码构建) · [架构](#架构) · [一起把它做完](#一起把它做完)

</div>

![笺注阅读器：扫描件《说文解字叙》](docs/screenshots/11-OCR-扫描件.png)

---

## 这是什么

古籍的阅读和做笔记，跟读现代电子书是两回事：

- 底本是**影印件**，没有文字层，选不中、搜不到；
- 版式是**竖排**，一行是一列，横着拖选只会串起几列的字；
- 字是**异体、生僻、康熙部首**，`⽂` 和 `文` 看起来一样，检索却对不上；
- 笔记要分**解释、疑难、衍生**——训诂、存疑、引申是三种不同的东西，混在一个「高亮」里没法用；
- 笔记会**跨书**——这本的注要指向那本的一段话，或者自建词典里的一个词条。

笺注就是按这些事做的。它不是通用阅读器：暂只收 PDF / DOCX 两种固定版式，不做找书，不做 AI 摘要，不联网（以后可能有）。

## 适合谁

**它是给「读古籍原本」的人做的**——读影印本、刻本、抄本、拓片扫描件的人，不是读白话译本、也不是读已经整理排印好的电子书的人。

如果你在做这些事，它大概对得上：

- 手上有一批自己扫的、或者从图书馆影像库下来的 **PDF 影印件**，想直接在原书上做笔记，而不是另开一个 Word 抄一遍；
- 读的是**竖排繁体**，异体字、避讳字、生僻字一堆，普通阅读器选不中、搜不到；
- 做的是**训诂、校勘、笺注**这类工作，笔记必须分得清「这条是解释」「这条是存疑」「这条是我自己引申的」；
- 需要把注记**钉死在具体位置**上——第几页、第几节、哪一句哪几个字，隔半年回来还能找得到；
- 会**同时读好几本书**，这本的注要指向那本的一段话。
- 作为一个**学习者**，自建学习**词典**的。

反过来说，如果你只是想找个看小说的阅读器，或者要的是 AI 帮你翻译、断句、生成摘要——**这个项目不是你要的**，它刻意不做这些。

## 一起把它做完

这个项目是**一个人（事实上是AI)**&#x5199;出来的，代码里那些「为什么这么绕」的地方，多半是踩过坑之后的妥协。它现在能用，但离「打磨好」还差得远——很多角落只有一个作者的一双手和有限的几台设备碰过。

**如果你有余力，欢迎接手一块。** 不需要从零开始，下面这些都是现成的缺口（AI整理的）：

| 方向          | 具体在等什么                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------- |
| **真机回归**    | 两端安装包都构建并签名了，但还没在真机上完整跑过。手上有 Android 手机 / 平板、或者不同 DPI 的 Windows 机器，装上跑一遍第 [验证清单](docs/ANDROID.md#5-验证清单需真机) 就是贡献 |
| **OCR 校对**  | 手上有清晰的繁体、竖排影印本？用它跑一遍识别，把认错的地方报出来，比任何合成测试都值钱                                                                      |
| **竖排误判**    | 字表、韵表、单字一列的版式会被判成竖排。有这类样张可以帮忙把判据调准                                                                               |
| **DOCX 排版** | 现在按单节书处理，分节、脚注、ruby 都还有余量                                                                                        |
| **界面与文案**   | 有设计底子的话，「案上简牍」这套视觉还能再往前走一步                                                                                       |
| **文档**      | 英文 README、使用教程、录屏，都还没有                                                                                           |

**不会写代码也能帮上忙**：贡献一些证明天才之存在的灵感。

报一个能复现的 bug、给一张出问题的样张截图、指出某句说明看不懂，都是实实在在的推进。项目最缺的不是代码量，是**真实使用场景的反馈**。

参与方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。作者响应可能不快（这是业余时间在做的事），但每个 Issue 都会看。

## 功能

### 阅读

- PDF 单页 / 对开双页，翻页 / 滚动，左起 / 右起，横排 / 竖排
- DOCX 走 `mammoth → 最小 EPUB → foliate-js`，保留目录层级与脚注
- 纸色（宣纸 / 夜读）与界面主题（纸色 / 深色 / 高对比）分开：纸色只管书页，界面主题管书架与菜单
- 正文左下角常驻缩放条，做成一柄黄杨木尺：`−` / 刻度滑杆 / `＋` / 点读数归位；木纹与刻度全是 CSS 渐变，不引位图
- 缩放每格 **×1.1**（不是固定百分比——线性 ±5% 在 50% 时相当于 +10%、在 200% 时只有 +2.5%，越放大越挪不动），另有 `Ctrl + =` / `Ctrl + -` / `Ctrl + 0`
- 手势缩放：笔记本触控板双指捏合、触摸屏双指、鼠标 `Ctrl + 滚轮`。触控板按帧步进、鼠标按幅度，一次捏合封顶 5 倍；PDF 以指针为锚，DOCX 改字号
- 捏合过程中只缩放版面、不重渲染（不闪白），松手才按新比例重画

### 批注

- **三类 × 四范围**：解释 / 疑难 / 衍生，字词句 / 页 / 节 / 书，共 12 种组合
- 跨页选一段话也是一条批注；双击选词、三击选行、方向键逐字逐行
- 编辑自动保存（停手 0.6 秒落库），切卡片、切页签、关面板都不丢字
- 锚点失效时可按引文模糊重定位；实在找不到会标 `lost`，不会静默丢弃
- 竖排页的「一行」按**列**算：三击、`Home`、`End` 选中的是一整列

### 批注之间的链接

笔记里的字可以指向别处——按页、按节、按一段话，或自建词典的词条。目标被删则灰显，不会连带失效。

### 手绘与贴图

- 笔 + 橡皮；粗细 0.6–12 点与不透明度是连续滑杆，颜色用色环取
- 压感可调，笔不报压感时按行笔速度模拟（快写细、慢写粗）；笔倾斜参与笔宽
- 荧光笔就是「粗 + 半透明」，已并入笔的属性，不单列工具
- 撤销重做、整页清空；贴图可缩放，丢失后可重选
- 数位板（高漫 / Wacom / XP-Pen / Huion）走标准 Pointer Events，驱动设置见 [`docs/TABLET.md`](docs/TABLET.md)

### 扫描件识别（OCR）

- 本地 tesseract.js，模型随包发布，**不联网**
- 按页识别，也可整本排队：可暂停、可取消、断点续做
- 方向默认自动：先按横排认一遍，词太少或词框像竖排时改竖排再认一遍，两遍按「词数 × 置信度」择优；也可手动指认横排 / 竖排
- 简体、繁体各带两套模型（`chi_sim` / `chi_sim_vert` / `chi_tra` / `chi_tra_vert`）
- 识别文本可整页校对；竖排页**按列校对、按列回写**，段数与列数不一致会拒绝保存并说明原因
- 认错或认不出的地方可以自己**补字 / 删字**，补的字与原文一样能选中、能批注、能检索
- 补字落为规范化字形（0~1 归一化坐标、五态、修订号），跨设备同步时可合并

### 词典

字 / 词 / 句式三类，按拼音首字母与句式类型分组，JSON / CSV 导入导出。词条可被批注链接指向。

### 同步

批注、笔记、补字走**你自己的 WebDAV**（坚果云 / Nextcloud / 群晖都行）在两台设备间对齐：

- 不经过任何服务器，账号密码只进系统钥匙串
- 合并按「人工确认优先 + 修订号」；两端同时改过同一条时两侧都留，另一条落成「冲突副本」并注明来源
- 每次同步会拿本机真值与上次推出去的状态比一遍，日志丢条不会永久少推一笔
- 两台设备各自导入同一个文件也能对上：变更记录带源文件哈希，对端按哈希认亲后自动改挂
- **书籍原件不同步**，两台设备各自导入同一本书

### 导出

- 批注导出 Markdown：三类分组、按页序、引文引用块、链接写成人话（「第 12 页」）
- 影印件导出录文 TXT：逐页成段、按视觉行还原，竖排按列

## 三条底线

|                   |                           |
| ----------------- | ------------------------- |
| **批注不改源文件**       | 原件导入即复制进应用数据目录，此后只读       |
| **无账号、无服务器、离线可用** | OCR 模型与 PDF 字体随包发布，不看当时的网 |
| **不做找书，不做 AI 功能** | 这是阅读器，不是书城，也不是摘要工具        |

## 截图

| 书架                                   | 批注与笔记                                  |
| ------------------------------------ | -------------------------------------- |
| ![书架](docs/screenshots/01-书架-网格.png) | ![批注](docs/screenshots/05-批注卡片与笔记.png) |
| **手绘**                               | **夜读主题**                               |
| ![手绘](docs/screenshots/06-手绘面板.png)  | ![夜读](docs/screenshots/07-夜读主题.png)    |

其余界面见 [`docs/screenshots/`](docs/screenshots)。

## 安装

从 Releases 下载：

| 平台                 | 文件                            | 说明                                |
| ------------------ | ----------------------------- | --------------------------------- |
| Windows 10/11 x64  | `Jianzhu_0.1.0_x64-setup.exe` | 当前用户安装，简体中文界面，WebView2 缺失时由安装器引导  |
| Android 8.0+ arm64 | `jianzhu-0.1.0-arm64.apk`     | 仅 arm64-v8a，32 位机型装不上；需允许安装未知来源应用 |

> **v0.1.0 状态**：两端安装包已构建并签名，但尚未在真机上完成完整回归。自用可以，生产慎用。见[已知限制](#已知限制)。

## 从源码构建

### 环境要求

| 项                | 版本                                          | 说明                                          |
| ---------------- | ------------------------------------------- | ------------------------------------------- |
| Node.js          | 22 LTS                                      | 含 npm 10                                    |
| Rust             | 1.92+                                       | 桌面与 Android 编译都要                            |
| MSVC Build Tools | VS 2022 生成工具 + Windows SDK                  | Windows 编译必需                                |
| JDK              | 17 或 21                                     | AGP 要求 ≥17；JDK 26 会报 unsupported class file |
| Android SDK      | Platform 34+ / Build Tools / Platform Tools | 需设 `ANDROID_HOME`                           |
| Android NDK      | 26.x                                        | Tauri 交叉编译需要                                |

WebView2 由安装包自动处理。

### 前端开发（无需 Rust / Android）

```bash
npm install
npm run dev      # http://localhost:5173
npm run check    # lint + 样式令牌 + typecheck + test，提交前跑这一个
npm run build    # 产出 dist/
```

浏览器下走 `src/platform/browser.ts` 回退实现（localStorage + IndexedDB），**只用于界面验证，不是产品形态**，与 Tauri 的 SQLite 数据互不相通。

### Windows 打包

```bash
find dist -type f -delete      # 见下方提示
npm run tauri build
```

产物：`src-tauri/target/release/bundle/nsis/Jianzhu_0.1.0_x64-setup.exe`。

### Android 打包

工程已生成并入库（`src-tauri/gen/android`），签名条件挂载——`keystore.properties` 存在才签，否则照常出 `*-unsigned.apk`。完整流程与三处手改清单见 [`docs/ANDROID.md`](docs/ANDROID.md)。

```bash
# 必须在纯 ASCII 路径下构建（NDK 的 ld.lld 读不了中文路径）
export ANDROID_HOME='.../Android/Sdk'
export NDK_HOME="$ANDROID_HOME/ndk/27.2.12479018"
export JAVA_HOME='.../jdk-21'

npx tauri android build --apk --target aarch64
```

### 构建提示

- **`beforeBuildCommand` 会重建 `dist/`**：打包前先清空 `dist/`，安装包别放 `dist/` 里（会被清掉）。
- **打包时别开着 `npm run dev`**：Vite 监视整个仓库（含 `src-tauri/target`），构建写 `jianzhu.exe` 时文件被占用，文件监视会抛 `EBUSY` 直接退出。
- 首次构建会编译全部 Rust 依赖，约 5–15 分钟。

### 随包资源

`npm run dev` / `npm run build` 前会自动从 `node_modules` 同步三份第三方运行时到 `public/`（都不入库）：

| 目录             | 体积        | 内容                                                             |
| -------------- | --------- | -------------------------------------------------------------- |
| `public/pdfjs` | 约 2.3 MB  | 169 个 cMap + 16 个标准字体。缺了它们，用预定义 CMap 或未内嵌字体的中文 PDF 会「能翻页、选不中字」 |
| `public/ocr`   | 约 14 MB   | tesseract worker + SIMD core + 简繁四个语言模型                        |
| `public/fonts` | 约 20.3 MB | 京華老宋体 WOFF2（正文字体）                                              |

OCR 默认只带 SIMD core（WebView2 与 Android WebView 7+ 都支持）。要支持不支持 SIMD 的老设备：

```bash
OCR_LEGACY_CORE=1 npm run assets   # 加回非 SIMD 核心，代价 +6.8 MB
```

打包环境的 CSP 必须放行 WebAssembly（`tauri.conf.json` 的 `script-src` 含 `'wasm-unsafe-eval'`）：OCR worker 是 blob URL 起的，继承页面 CSP，缺了它核心 wasm 无法编译，而 tesseract 对这个失败既不 resolve 也不 reject——症状是「识别永远卡在 28%」，开发服务器却一切正常。

## 架构

```
src/core/        纯函数：锚点、选区、横竖判定、批注、链接、覆盖层、字形、同步合并
src/platform/    平台能力：tauri.ts（唯一允许 import @tauri-apps/*）、browser.ts 回退
src/renderers/   PDF / DOCX 渲染与页内交互
src/app/         书架、阅读器、词典、设置等页面与 Zustand store
src/ocr/         识别引擎、方向判定、取消、后处理
src-tauri/       Tauri 壳；Rust 侧只有 WebDAV 传输与钥匙串两个模块
```

技术栈：**React 18 + TypeScript(strict) + Vite + Zustand**，原生 CSS 变量，不引 UI 组件库；**Tauri 2**（Rust 侧不自研业务代码，只用官方插件 fs / sql / dialog / opener）；**pdfjs-dist 4.10.38**；**mammoth + JSZip + foliate-js**；**perfect-freehand**；**tesseract.js**；**SQLite**。

设计取舍与实现细节见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 测试

```bash
npm test        # Vitest，只覆盖 src/core/ 纯函数层
npm run check   # 外加 eslint + 样式令牌 lint + tsc
```

`src/core/` 是刻意做成纯函数的：锚点计算、选区几何、横竖判定、同步合并都能脱离 DOM 与 Tauri 单测。界面层用 Playwright 冒烟脚本（`scripts/smoke-*.mjs`），需要先 `npm run dev` 占住 5173：

```bash
npm i -D playwright --no-save && npx playwright install chromium
node scripts/smoke-ocr.mjs      # 无文字层识别 / 取消 / 竖排校对按列回写 / 繁体横竖（52 项）
node scripts/smoke-sync.mjs     # 自带最小 WebDAV，跑推→拉→合并→冲突副本（34 项）
```

## 已知限制

- 只支持 PDF / DOCX。EPUB / MOBI / AZW3 / FB2 / TXT / DjVu / CBZ 导入时会告诉你用什么工具转成 PDF，转换在你本机做，程序不代下载。
- DOCX 无页坐标，故不支持手绘、贴图、补字，且按单节书处理。
- 放大到 400% 时单页画布按 16 MP 上限压过分辨率，真要「1:1 看纸纹」还不够（瓦片化未做）。
- 繁体 OCR 需手动选「横排（繁）/ 竖排（繁）」——自动档不猜字形，免得每页都跑简繁两遍。罕见异体、手写体与严重漫漶的影印本仍建议逐页校对。
- 正文用京華老宋体，字形不符合现代文字规范（作者明确说明），不适合教育或正式场合。
- 同步只覆盖状态面，书籍原件不同步；冲突副本只落库，没有「并排合并」界面。同步落地后阅读器不会立刻重绘，重开或切页才能看到。
- Android 构建必须在纯 ASCII 路径下进行（NDK 的 `ld.lld` 读不了中文路径）。
- 两端安装包尚未在真机完成完整回归。

## 贡献

缺口清单见上面的[一起把它做完](#一起把它做完)。提交代码前请跑 `npm run check`，并读一下 [`CONTRIBUTING.md`](CONTRIBUTING.md) 里的几条硬约束（样式令牌、平台层边界、`src/core/` 的纯函数约定）。

## 许可证

[MIT](LICENSE)。

## 致谢

笺注站在这些项目上：[pdf.js](https://mozilla.github.io/pdf.js/) · [foliate-js](https://github.com/johnfactotum/foliate-js) · [mammoth.js](https://github.com/mwilliamson/mammoth.js) · [tesseract.js](https://github.com/naptha/tesseract.js) · [perfect-freehand](https://github.com/steveruizok/perfect-freehand) · [Tauri](https://tauri.app) · [React](https://react.dev) · [Zustand](https://zustand.docs.pmnd.rs/)。正文字体为京華老宋体（`@fontpkg/king-hwa-old-song`）。
