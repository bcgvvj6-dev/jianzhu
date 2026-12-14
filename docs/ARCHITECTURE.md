# 架构与设计取舍

这份文档回答两个问题：代码为什么这样分层，以及几个关键的技术决定当初是怎么选出来的。想改行为之前先读它。

## 一、分层与边界

```
┌──────────────────────────────────────────────────────────────┐
│  src/app/         书架 · 阅读器 · 词典 · 设置 · Zustand store │
├──────────────────────────────────────────────────────────────┤
│  src/renderers/   PdfView / DocxView · 文字层 · 高亮 · 手绘层 │
├──────────────────────────────────────────────────────────────┤
│  src/core/        纯函数：锚点 · 选区 · 横竖判定 · 批注 ·      │
│                   链接 · 覆盖层 · 字形 · 同步合并             │
├──────────────────────────────────────────────────────────────┤
│  src/platform/    唯一平台边界（tauri.ts / browser.ts 同签名） │
└──────────────────────────────────────────────────────────────┘
```

三条边界，违反即失控：

1. **`src/core/` 不碰环境。** 不 import DOM API、不 import `@tauri-apps/*`、不读全局 store。所有输入走参数，所有输出是返回值。这是全项目唯一有单测的地方，也是唯一能在浏览器与 Tauri 两条路径上行为一致的地方。
2. **原生能力只从 `src/platform/tauri.ts` 出去。** 其他目录 import `@tauri-apps/*` 一律拒绝。`browser.ts` 提供同签名的回退（localStorage + IndexedDB），只用于界面验证。
3. **Rust 侧不自研业务逻辑。** 除 WebDAV 传输与钥匙串外，只用官方插件（fs / sql / dialog / opener）。合并、冲突、哈希认亲全在前端 `src/core/`，因为那里能单测。

## 二、数据模型

SQLite，迁移的唯一来源是 `src/platform/migrations.ts`（Rust 侧不另建连接池、不另跑迁移）。原则：**一次迁移建完，之后只加迁移，不改旧迁移**。

| 表 | 用途 |
|---|---|
| `documents` | 书：标题、作者、格式、`file_path`（相对路径）、`file_hash`（SHA-256，导入去重与同步认亲都靠它）、`toc_json`、`settings_json`、`category` |
| `annotations` | 批注：`category`（explain / doubt / derive）× `scope`（text / page / section / book）+ `anchor_json` + `quote_text` + `note_md` |
| `annotation_links` | 批注内的链接：`target_kind`（doc / dict）、`target_doc_id`、`target_anchor_json` |
| `document_categories` | 多分类关联（一本书可同时归「经部」与「待读」），写入时同步回 `documents.category = categories[0]` |
| `overlays` | 手绘与贴图，一页一条 ink 记录 |
| `dict_entries` | 自建词典：字 / 词 / 句式 |
| `glyph` | 人工补字的持久化真值：0~1 归一化坐标、五态、修订号 |
| `page_meta` | 页面尺寸等派生信息 |
| `change_log` / `sync_state` | 同步：待推变更队列与「上次推出去的状态」 |

`toc_json` 一份字段两种格式：DOCX 存 `{index, title, level, anchorId}`，PDF 存 `{title, page, level}`，解析器按 `anchorId` 是否存在区分，互不误读。

## 三、锚点：全项目最难的部分

批注不能改源文件，所以批注的位置只能**存下来再找回去**。找不回去，批注就死了。

### 四种锚点

```ts
{ kind: "pdf",     page, rects: [[x0,y0,x1,y1], ...], prefix, suffix, text }
{ kind: "cfi",     cfi, prefix, suffix, text }          // DOCX
{ kind: "page",    page }
{ kind: "section", tocIndex }
{ kind: "book" }
```

PDF 的 `rects` 用**归一化或 scaled 坐标**，绝不存屏幕像素——换设备、换缩放、换 DPI 都要能落回原处。

### 三级重定位

1. 按坐标 / CFI 直接定位；
2. 失败则用 `prefix + text + suffix` 在页面文本里模糊匹配；
3. 再失败返回 `{ status: "lost" }`，界面灰显并提示「按引文重定位」，绝不静默丢弃。

### 一个反直觉的约束：锚点文本必须是连续切片

PDF 的锚点 `text` **必须**是页面索引里的连续一段（`contiguousRangeOf` + `readableSlice`）。

原因：拖选是逐行取交集的，逐行拼接出来的串在连续页面文本里根本搜不到——多行批注会一生下来就判 `lost`。

但卡片上给用户看的引文是**另一份**（用户真正划中的那段，`Segment.quote`）。两者不可混用：前者为机器重定位，后者为人阅读。差异过大时卡片挂一个「含相邻行列」的小标提示。

## 四、竖排与文字选择

竖排书最大的坑：**一行是一列**。按 y 坐标判行，会选出一条横跨多列的横带。

- **方向判定**：三态 `auto | on | off`，默认 `auto`。`auto` 走 `src/core/verticalDetect.ts` 的几何判定，三条判据缺一不可：正文列 ≥ 2、列「高 / 宽」中位数 ≥ 4、字框「高 ≥ 0.6×宽」的占比 ≥ 0.5。结果按文本项数组 `WeakMap` 缓存。
- **为什么要有 `auto`**：设置里只有一个默认 `false` 的布尔时，竖排书默认吃横排模型，竖着拖一列一个字都选不中。这是历史灾情。
- **选区统一入口**：`selectForMode(items, drag, mode)`，组件里不要再写 `vertical ? selectVertical : selectHorizontal`。
- **容差**：横排字符判定带 25% 字宽容差（下限 0.5pt）；竖排列命中除「覆盖 ≥30% 列宽」外，还认「拖拽矩形整条落在列内」——直上直下拖只有几像素宽，只认覆盖率永远落空。
- **整行取整**：三击 / `Home` / `End` 走 `columnRangeAt`（横向重叠过半即同列），不是 `rowRangeAt`。
- **阅读顺序**：页面索引按阅读顺序排（横排按行、竖排按列），旧批注仍按原顺序兜底查找。

## 五、PDF 渲染

- **pdfjs-dist 固定在 4.10.38**。5.x 依赖 Chrome 140+ 的 ES2026 API，WebView2 与 Android WebView 都跟不上。worker 由 `src/renderers/pdf/pdfjs.ts` 包一层补丁（`toHex`）。
- **文字选择用官方 `TextLayer` + 原生选区**，竖向用自研列聚类。
- **没有接入 `react-pdf-highlighter` 的组件**，只沿用它的锚点机制（scaled 坐标）。原因：它依赖另一份 pdf.js 4.4 与自持滚动模型，与本项目的「页占位 + 按页重定位」打架。
- **cMap 与标准字体必须自带**（`public/pdfjs`，169 个 cMap + 16 个字体）。缺了它们，用预定义 CMap 或未内嵌字体的中文 PDF 会「能翻页、选不中字」——不报错，只是静默取不到字。
- **画布像素预算**：单页上限 16 MP，超出按比例降分辨率再 `drawImage` 贴回，避免高倍缩放时 OOM。
- **手势中不重渲染**：`gestureRatio = zoomDraft / settings.zoom` 走 CSS `zoom`，收口时才按新比例重画。重渲染先画离屏再贴回（`OFFSCREEN_MAX_PIXELS = 6_000_000`），捏合中不闪白。

## 六、DOCX 渲染

`mammoth（docx → HTML）→ JSZip（打包成最小 EPUB）→ foliate-js（排版）`。

不自研排版：DOCX 的样式继承、分页、脚注、ruby 是一整个沼泽，foliate-js 已经趟过。

- **锚点用 CFI**（EPUB Canonical Fragment Identifier），配 `prefix / text / suffix` 双保险。
- **软设置就地改样式，硬设置重建 EPUB**：字号、行距这类只改 CSS；竖排、字体这类要重建。
- **样式直接写进 iframe**，不用 `renderer.setStyles`——那个接口会把已有样式覆盖掉。
- **iframe 里的节点必须按 `nodeType` 判**，不能用主窗口的 `instanceof`（跨 document 的构造器不是同一个）。
- **DOCX 无页坐标**，所以不支持手绘、贴图、补字；按单节书处理。
- **手势要自己接**：iframe 的 wheel / touch 不跨 document 冒泡，父层 hook 收不到。`Ctrl/⌘ + wheel` 必须先分流去改字号，否则会落到翻页分支。

## 七、手势与缩放

判定全在 `src/core/gesture/`（纯函数 + 单测），接入在 `src/renderers/usePinchZoom.ts`。

### 触控板 vs 鼠标

浏览器里触控板捏合表现为「`ctrlKey` + 极小 `deltaY` 的 wheel」，与鼠标 `Ctrl + 滚轮` 同一条路，但两者算法不同：

| 设备 | 算法 | 理由 |
|---|---|---|
| 触控板 | 按帧步进，每帧 1.8% | 真机 `deltaY` 在 1–150 之间无梯度跳变，按幅度算就是「慢捏不动、快捏一帧到底」 |
| 鼠标 | 按幅度，`WHEEL_GAIN_MOUSE = 720` | 一格约 +15%，封顶 1.3 倍 |

设备判据以**频率**为主（间隔 ≤60ms 连发即触控板），幅度只留 `|deltaY| ≤ 12` 的兜底。`normalizeWheelDelta` 先把 `deltaMode` 的行 / 页折成像素。

### 第一帧先按住再判设备

`src/core/gesture/wheelBurst.ts` 的 `planWheelFrame` / `flushHeldFrame` 把一串 wheel 的**第一帧挂起 60ms**，等第二帧来看它是连发（触控板）还是单发（鼠标滚轮），再决定走哪条路。

不这么做，快捏时第一帧会被当成鼠标滚轮，一帧放大十几趴然后又弹回。

### 其他约定

- 监听挂在**捕获阶段**（内层 `stopPropagation` 也吃不掉）。
- 一串事件停顿 220ms 收口提交，一次手势最多 5 倍（`limitGestureZoom`）。
- `touch-action` 保持 `none`，别改回 `pan-y`。
- 桌面端 `zoomHotkeysEnabled: false`，保证 `ctrl+wheel` 不被 WebView2 自己吃掉。
- 新增页内指针交互时，先查 `isPinching()`（`gestureGate.ts` 会通知文字层放弃拖选）。
- PDF 的指针锚点不自己改 `scrollTop`，而是经 `onWheelFocal` 交给 `PdfView` 既有的「按页 + 页内比例重定位」effect——自己设会被那个 effect 覆盖。

## 八、样式与主题

```
tokens.primitive.css   唯一色值来源（色相环、木尺、铜游标、漆条、功能色都在这里）
      ↓
tokens.semantic.css    组件唯一入口
      ↓
tokens.component.css
      ↓
themes/{paper,dark,high-contrast}.css
      ↓
styles.css
      ↓
safe-area.css          必须最后，覆盖顶栏内边距
```

- **组件里不许写裸色值**，`npm run check` 会跑 `scripts/lint-tokens.mjs` 把关。
- 界面主题（纸色 / 深色 / 高对比）与每本书的「纸色」是两条轨：前者管书架与菜单，后者只管书页。
- 视觉语言「案上简牍」：朱 = 器物身份（朱印、书口线），金 = 此刻状态（当前标签、主按钮、焦点环）。**金只做线不做字。**

**安全区**：顶栏自己 `padding-top: calc(原值 + var(--safe-top))`，不盖垫片；横向由 `.app-shell` 让位；键盘弹起时 `src/app/safeArea.ts` 把 `--safe-bottom` 置 0。原生侧只调状态栏图标明暗，**不许加 padding**（会双倍）。

## 九、补字：glyph 表

OCR 认错或认不出的字，用户可以自己补。补的字要能选中、能批注、能检索，还要能跨设备同步。

- **不写 IndexedDB 补丁**。补字落 `glyph` 表，`src/core/glyph.ts` 的 `patchToGlyphs` / `glyphsToPatch` 在 glyph 与 `PageTextPatch` 之间双向投影——选区、锚点、检索仍只吃 `TextItemLike[]`，显示层零改动。
- 坐标 **0~1 归一化**，相对页面宽高。
- 五态：`draft | confirmed | missing | uncertain | rejected`，合并优先级 `confirmed > uncertain > missing > draft > rejected`。
- 写入按内容比对，变了才抬 `rev`。

## 十、OCR

- **全部本地**：tesseract.js + 随包模型，12MB 换「打开就能用」。
- **只带 SIMD core**：17MB → 9.9MB。老设备需 `OCR_LEGACY_CORE=1 npm run assets` 加回。
- **方向自动判定**：横竖各认一遍，按「词数 × 置信度」择优。繁体不参与自动档——猜字形要把整页跑两遍，代价太大，改由用户显式指认。
- **取消立即停**：页内靠杀 worker，不必等这一页跑完。
- **整本识别 = 可暂停队列 + 按页缓存**，断点续做。
- **重做识别后删字会漂**：漂几个 pt 的自动认回；认不回来的（原文认成别的字、换行、容差内有两个同样的字）**不乱删**，说明条直说「N 处删字对不上原位置」并指向补字面板。
- **CSP 必须放行 WebAssembly**（`script-src` 含 `'wasm-unsafe-eval'`）。worker 是 blob URL 起的，继承页面 CSP；缺了它核心 wasm 无法编译，而 tesseract 对这个失败既不 resolve 也不 reject——症状是「识别永远卡在 28%」，开发服务器却一切正常。

## 十一、同步

**只同步状态面**（批注 / 笔记 / 补字），不同步书籍原件。

- **传输**：Rust 侧 `src-tauri/src/sync/webdav.rs`，只做四个动词 + MKCOL。用 `reqwest` + `rustls` + `webpki-roots`——Android 上没有 OpenSSL，schannel / openssl 都不可用。**不用 `tauri-plugin-http`**：它走 WebView 的 CORS，而 WebDAV 服务器不发 CORS 头。
- **凭证**：只进系统钥匙串（`keyring`），不进 SQLite、不进 IPC 日志。Android 无 keyring 后端，故按 target 排除，密码不落盘。
- **合并**：「人工确认优先 + 修订号」。两端同时改过同一条时两侧都留，另一条落成「冲突副本」并在正文里写明来源。
- **认亲**：变更记录带源文件哈希。两台设备各自导入同一个文件时，对端那本书按哈希认亲后自动改挂到本机这一本；本机没有的书会报出书名并提示「导入同一文件后即可合并」。
- **日志兜底**：每次同步拿本机真值与「上次推出去的状态」比一遍，缺的自动补记——日志丢条不会永久少推一笔。

## 十二、几个「为什么不」

| 想做的事 | 没做，因为 |
|---|---|
| 用 `react-pdf-highlighter` 的组件 | 它自带另一份 pdf.js 4.4 与滚动模型，与本项目的页占位重定位冲突。只借它的锚点坐标机制 |
| 用原生选区做 PDF 文字选择 | 竖排下原生选区按视觉行取交集，会串列。改为「拖拽矩形 × 字符几何」自算 |
| 自研 DOCX 排版 | 样式继承、分页、脚注、ruby 是沼泽，foliate-js 已经趟过 |
| 引 UI 组件库 | 视觉是「案上简牍」，组件库的默认间距与阴影全是干扰。原生 CSS 变量够用 |
| 建全文索引 | 批注量级在千条以内，`LIKE` 足够；引入 FTS 要维护分词与重建 |
| 用 `tauri-plugin-http` 做 WebDAV | 它走 WebView 的 CORS，WebDAV 服务器不发 CORS 头 |
| 把书也同步上去 | 一本书几十 MB，用户的网盘不该被当 CDN；而且涉及版权 |
| 加 AI 摘要 / 自动标点 | 项目底线：不做 AI 功能，不联网 |
