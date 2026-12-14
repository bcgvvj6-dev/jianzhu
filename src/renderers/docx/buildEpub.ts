/**
 * DOCX → 内存 EPUB（不落盘）：mammoth 的 HTML 包成最小 EPUB 3 单节书，交给 foliate-js 渲染。
 *
 * 为什么走 EPUB：foliate-js 只认 EPUB 结构（spine / nav / CFI），
 * 而 CFI 正是 DOCX 批注锚点的存储格式（见 docs/ARCHITECTURE.md 第六节）。
 *
 * 关键约束：`mimetype` 必须是 ZIP 的第一个条目且不压缩，否则 foliate 打不开。
 * 字号 / 行距 / 竖排 / 主题都烘进 style.css，改设置时重建这个 zip（毫秒级）。
 */
import type { ReaderSettings } from '../../core/settings';
import { THEME_VARS } from '../../core/settings';
import type { TocEntry } from '../../core/docx';

const BOOK_ID = 'urn:uuid:6f1d1c1a-3f4e-4b7a-9a2c-6a1f0e5d2b11';

export interface EpubOptions {
  /** 已补 id 的正文 HTML（annotateDocxHtml 的输出） */
  html: string;
  title: string;
  toc: readonly TocEntry[];
  settings: ReaderSettings;
  /** 正文字体的绝对 URL（老宋）；缺省则用系统宋体（D-093） */
  fontUrl?: string;
}

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 版心尺寸随缩放变化（100% = 720px 宽 / 1440px 高） */
function inlineSize(zoom: number): number {
  return Math.round((720 * zoom) / 100);
}

function blockSize(zoom: number): number {
  return Math.round((1440 * zoom) / 100);
}

export function epubStyle(settings: ReaderSettings, fontUrl?: string): string {
  const vars = THEME_VARS[settings.theme];
  const writingMode = settings.vertical ? 'vertical-rl' : 'horizontal-tb';
  /* 老宋要跟着进 iframe（D-093）：EPUB 里的字体不会自动继承外层 @font-face，
     必须在这份 style.css 里再声明一次，并用绝对 URL 指向应用里的字体文件
     （iframe 是 blob:，相对路径没有可靠的基准）。 */
  const face = fontUrl
    ? `@font-face {
  font-family: 'Jianzhu OldSong';
  src: url('${fontUrl}') format('woff2');
  font-weight: 400;
  font-style: normal;
  font-display: swap;
}
`
    : '';
  return `${face}html {
  writing-mode: ${writingMode};
  /* 底色交给应用层：竹帘、纸纤维与正文同处一个平面，DOCX 才不会像贴了张白纸 */
  background: transparent;
}
body {
  margin: 0;
  padding: 0;
  color: ${vars['--ink']};
  background: transparent;
  font-family: "Jianzhu OldSong", "Songti SC", "STSong", "SimSun", "Source Han Serif SC", "Noto Serif SC", serif;
  font-size: ${settings.fontSize}px;
  line-height: ${settings.lineHeight};
  text-align: justify;
  word-break: break-word;
  overflow-wrap: break-word;
}
p {
  margin: 0 0 0.8em;
  text-indent: 2em;
}
h1, h2, h3, h4, h5, h6 {
  line-height: 1.5;
  margin: 1.2em 0 0.6em;
  font-weight: 600;
  text-indent: 0;
}
h1 { font-size: 1.5em; }
h2 { font-size: 1.3em; }
h3 { font-size: 1.15em; }
h4, h5, h6 { font-size: 1em; }
blockquote {
  margin: 0.8em 0;
  padding-inline-start: 1em;
  border-inline-start: 2px solid ${vars['--line']};
  color: ${vars['--ink-soft']};
  /* 引文与图注属「说明性文字」，用仿宋与正文的宋体拉开层次 */
  font-family: "FangSong", "STFangsong", "FangSong_GB2312", "SimSun", serif;
}
figcaption, caption, .caption {
  font-family: "FangSong", "STFangsong", "FangSong_GB2312", "SimSun", serif;
  font-size: 0.86em;
  color: ${vars['--ink-soft']};
}
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; max-width: 100%; }
td, th { border: 1px solid ${vars['--line']}; padding: 0.2em 0.4em; }
`;
}

function containerXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
}

function contentOpf(title: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="bookid">${BOOK_ID}</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    <dc:language>zh-CN</dc:language>
    <meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
    <item id="doc" href="text/doc.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="doc"/>
  </spine>
</package>`;
}

function navXhtml(toc: readonly TocEntry[]): string {
  const items = toc
    .map((entry) => `        <li><a href="text/doc.xhtml#${escapeXml(entry.anchorId)}">${escapeXml(entry.title)}</a></li>`)
    .join('\n');
  const list = items === '' ? '        <li><a href="text/doc.xhtml">正文</a></li>' : items;
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="zh-CN">
  <head><title>目录</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>目录</h1>
      <ol>
${list}
      </ol>
    </nav>
  </body>
</html>`;
}

function docXhtml(html: string, title: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" lang="zh-CN">
  <head>
    <title>${escapeXml(title)}</title>
    <link rel="stylesheet" type="text/css" href="../style.css"/>
  </head>
  <body>
${html}
  </body>
</html>`;
}

/** 生成 EPUB；调用方负责把 Blob 包成 File 交给 foliate */
export async function buildDocxEpub(options: EpubOptions): Promise<Blob> {
  // JSZip 按需加载，避免进主包
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  // mimetype 必须第一个条目且不压缩
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', containerXml());
  zip.file('OEBPS/content.opf', contentOpf(options.title));
  zip.file('OEBPS/nav.xhtml', navXhtml(options.toc));
  zip.file('OEBPS/style.css', epubStyle(options.settings, options.fontUrl));
  zip.file('OEBPS/text/doc.xhtml', docXhtml(options.html, options.title));
  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/epub+zip',
    compression: 'DEFLATE',
  });
}

/** foliate 分页器的版心尺寸（px），由缩放推导 */
export function epubSizes(settings: ReaderSettings): { inline: number; block: number } {
  return { inline: inlineSize(settings.zoom), block: blockSize(settings.zoom) };
}
