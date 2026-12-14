# 贡献指南

笺注是一个自用工具开源出来的项目，节奏不快，但对代码边界比较认真。Issue 与 PR 都欢迎。

## 开始之前

- 想改行为，先开 Issue 说清楚场景。这个项目的很多"怪"设计是为了迁就古籍的排版现实，改动前先确认那条约束还在。
- 不要提交重构型 PR（改目录、换状态库、引 UI 组件库）。这类改动需要先讨论。
- 不要引入需要联网的运行时依赖。离线可用是底线。

## 开发

```bash
npm install
npm run dev        # http://localhost:5173
npm run check      # 提交前必须通过：eslint + 样式令牌 + tsc + vitest
```

`npm run dev` 与 `npm run build` 会自动把 pdfjs 的 cMap、OCR 模型、正文字体同步到 `public/`（三者都不入库，别手动加）。

## 五条硬约束

改代码前先看这几条，违反任何一条 PR 都会被退回：

1. **原生能力只在 `src/platform/tauri.ts` 里调用。** 其他目录禁止直接 `import` `@tauri-apps/*`。浏览器回退实现在 `src/platform/browser.ts`，两边必须同签名。
2. **组件里不许写裸色值。** 颜色只有一个来源：`src/styles/tokens.primitive.css` → `tokens.semantic.css` → `tokens.component.css` → `themes/*.css`。`npm run check` 会跑 `scripts/lint-tokens.mjs` 把关，新增裸色值会直接失败。
3. **`src/core/` 只放纯函数，且必须有测试。** 不碰 DOM、不碰 Tauri、不读全局状态。锚点、选区几何、横竖判定、同步合并能脱离环境单测，是这个项目唯一还能维护下去的原因。
4. **批注绝不写回源文件。** 原件导入即复制进应用数据目录，此后只读。任何"顺手改一下源 PDF"的实现都不要提。
5. **不新增网络请求。** 唯一的网络出口是用户自己配置的 WebDAV，走 Rust 侧 `src-tauri/src/sync/webdav.rs`。OCR 模型、字体、cMap 全部随包发布。

## 提交信息

```
<范围>: <做了什么>

可选正文，说清"为什么"，不必说"怎么改的"（diff 里有）。
```

范围用目录或模块名：`core/selection`、`renderers/pdf`、`app/reader`、`ocr`、`sync`、`docs`。

## PR

- 一个 PR 只做一件事。
- 改了 `src/core/` 就带测试；改了界面就附一张截图。
- 改动涉及数据表结构时，**只加新迁移，不改旧迁移**（`src/platform/migrations.ts` 是唯一来源）。
- 说明你测过什么：`npm run check` 的结果、以及手动走过哪些路径。

## 报告问题

请附上：系统与版本、书籍类型（PDF 文字层 / 扫描件 / DOCX）、复现步骤、期望与实际。涉及排版的问题请附截图——"竖排选不中字"这类描述不看图很难判断是选区几何还是方向判定。

**不要**在 Issue 里附整本受版权保护的古籍。用一个能复现问题的最小样张，或描述版式特征。
