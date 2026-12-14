/**
 * 格式策略：笺注只读**固定版式**的 PDF 与 DOCX。
 *
 * 为什么不做 EPUB / MOBI / FB2：那些是「可重排」格式，要读就得把渲染内核
 * （foliate 那一家）装回来，包体与复杂度都会回潮，而且古籍影印件本来就不是
 * 它们的强项。转换是更好的边界——把重排格式转成固定版式 PDF，再走标准 PDF 流程。
 *
 * 这个模块只做两件事，都是纯函数：
 * 1. 认格式（按扩展名）；
 * 2. 给「怎么转」的人话说明（本机 Calibre 一条命令，或 Pandoc）。
 * 不检测、不执行、不下载——本程序无服务器、不联网，转换由用户在自己机器上做。
 */

export type BookFormat =
  | 'pdf'
  | 'docx'
  | 'epub'
  | 'mobi'
  | 'azw3'
  | 'fb2'
  | 'txt'
  | 'djvu'
  | 'cbz'
  | 'other';

/** 能直接导入的格式 */
export const READABLE_FORMATS: readonly BookFormat[] = ['pdf', 'docx'];

const EXT_MAP: Record<string, BookFormat> = {
  pdf: 'pdf',
  docx: 'docx',
  epub: 'epub',
  mobi: 'mobi',
  azw: 'mobi',
  azw3: 'azw3',
  fb2: 'fb2',
  fb2zip: 'fb2',
  txt: 'txt',
  djvu: 'djvu',
  djv: 'djvu',
  cbz: 'cbz',
  cbr: 'cbz',
};

/** 扩展名 → 格式。没有扩展名或认不出的一律 `other` */
export function detectFormat(fileName: string): BookFormat {
  const match = /\.([A-Za-z0-9]+)$/.exec(fileName.trim());
  if (!match) return 'other';
  return EXT_MAP[match[1]!.toLowerCase()] ?? 'other';
}

export function isReadable(fileName: string): boolean {
  return READABLE_FORMATS.includes(detectFormat(fileName));
}

export interface ConvertHint {
  /** 报错行里那句短的：「这是 EPUB，需先转成 PDF」 */
  reason: string;
  /** 弹层里的分步说明 */
  steps: string[];
  /** 可直接复制的命令（没有就给空串） */
  command: string;
  /** 推荐工具名，用于弹层标题 */
  tool: string;
}

const EPUB_LIKE: readonly BookFormat[] = ['epub', 'mobi', 'azw3', 'fb2'];

/**
 * 不支持的格式 → 转换指引。支持的直接返回 null（调用方不该问）。
 *
 * 命令里的 `"书名.xxx"` 是占位：用引号是因为古籍书名常带空格与括号，
 * 复制后改成自己的文件名即可。
 */
export function convertHint(fileName: string): ConvertHint | null {
  const format = detectFormat(fileName);
  if (READABLE_FORMATS.includes(format)) return null;

  if (EPUB_LIKE.includes(format)) {
    return {
      reason: `这是 ${format.toUpperCase()}（可重排电子书），笺注只读固定版式，需先转成 PDF`,
      tool: 'Calibre',
      steps: [
        '安装 Calibre（免费，calibre-ebook.com），Windows 版自带命令行工具 ebook-convert。',
        '把书转成 PDF：下面这条命令在「命令提示符」里执行，文件名换成你自己的。',
        '转好的 PDF 拖回书架即可导入；扫描件式的 PDF 还能直接用识别与补字。',
      ],
      command: 'ebook-convert "书名.epub" "书名.pdf" --paper-size a4 --pdf-page-numbers',
    };
  }

  if (format === 'txt') {
    return {
      reason: '这是纯文本，笺注需要固定版式（页码、版心），需先转成 PDF',
      tool: 'Pandoc',
      steps: [
        '安装 Pandoc（pandoc.org），或用 Calibre 的 ebook-convert 也行。',
        '转成 PDF 后导入。纯文本没有页码，转出来的 PDF 页码由转换器生成。',
        '想保留章节层级：先把 txt 整理成 Markdown 的标题行（# / ##），转出来的目录才认得出来。',
      ],
      command: 'pandoc "书名.txt" -o "书名.pdf" --pdf-engine=xelatex -V CJKmainfont="SimSun"',
    };
  }

  if (format === 'djvu') {
    return {
      reason: '这是 DjVu（扫描件常用），笺注不直接读，需先转成 PDF',
      tool: 'DjVuLibre / Calibre',
      steps: [
        '装 DjVuLibre（djvu.sourceforge.net），它带 ddjvu 命令。',
        '逐页导出成 PDF；若原书是彩页，把 -format 换成 pdf 后画质选 300dpi 起步。',
        '转好的 PDF 导入后，没有文字层的页可以整本识别。',
      ],
      command: 'ddjvu -format=pdf -quality=85 "书名.djvu" "书名.pdf"',
    };
  }

  if (format === 'cbz') {
    return {
      reason: '这是图片压缩包（CBZ/CBR），当前版本还不支持，可先打包成 PDF',
      tool: 'Calibre',
      steps: [
        'CBZ 就是一堆按页序命名的图片，本质是扫描件。',
        '用 Calibre 或任意「图片转 PDF」工具合成一个 PDF（每张图一页，顺序按文件名）。',
        '转好的 PDF 导入后可直接识别、批注、补字。',
      ],
      command: 'ebook-convert "书名.cbz" "书名.pdf" --output-profile=tablet',
    };
  }

  return {
    reason: '这个格式笺注读不了，只支持 PDF 与 DOCX',
    tool: 'Calibre',
    steps: [
      '笺注只读固定版式的 PDF 与 DOCX。',
      '其它格式（EPUB / MOBI / AZW3 / FB2 / TXT / DjVu / CBZ）请先转成 PDF。',
      'Calibre 支持绝大多数电子书格式互转，转换时选「PDF」输出即可。',
    ],
    command: '',
  };
}
