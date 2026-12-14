/**
 * WebDAV 的 PROPFIND 响应解析（P4）。
 *
 * 为什么在 core 里用正则而不是 DOMParser：Rust 侧只回原始 XML，解析放这里才能
 * 单测；而且我们只要 `<D:href>` 与「是不是集合」两件事，用不到完整的 XML 能力。
 * 各家的命名空间前缀五花八门（`d:`、`D:`、`lp1:`、无前缀），所以标签名按后缀匹配。
 *
 * 判目录只看 href 末尾的 `/` —— 这是 WebDAV 的惯例；`resourcetype/collection`
 * 只在少数服务器上才填。两条都不信时宁可当文件，GET 一下自然知道。
 */

export interface DavEntry {
  /** 服务器原样的 href（可能是绝对 URL，也可能只是路径） */
  href: string;
  /** 末段名字（已解码），根目录为空串 */
  name: string;
  isDir: boolean;
}

const HREF_RE = /<(?:[\w.-]+:)?href\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?href>/gi;

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

/** href 的末段名字；`/a/b/` → `b`，`/a/b.json` → `b.json`，`/` → 空串 */
export function nameOfHref(href: string): string {
  const trimmed = href.replace(/\/+$/, '');
  const cut = trimmed.lastIndexOf('/');
  const last = cut >= 0 ? trimmed.slice(cut + 1) : trimmed;
  return decodeSafe(unescapeXml(last.trim()));
}

export function parsePropfind(xml: string): DavEntry[] {
  const out: DavEntry[] = [];
  const seen = new Set<string>();
  for (const match of xml.matchAll(HREF_RE)) {
    const raw = (match[1] ?? '').trim();
    if (raw === '') continue;
    const href = decodeSafe(unescapeXml(raw));
    if (seen.has(href)) continue;
    seen.add(href);
    out.push({ href, name: nameOfHref(href), isDir: /\/$/.test(raw) });
  }
  return out;
}

/**
 * 取某个目录下的直接子项名字。
 * PROPFIND 总会把目录自己也列出来（`/a/b/`），所以按名字排除自身；
 * 另外滤掉空名字与跨层路径，避免把 `/a/b/c.json` 当成 `/a/b` 的子项。
 */
export function childNames(entries: readonly DavEntry[], selfName: string): DavEntry[] {
  return entries.filter((e) => e.name !== '' && e.name !== selfName && !e.name.includes('/'));
}

/** 从文件名里取同步包的序号：`000000000012.json` → 12；不是包就返回 null */
export function packSeqOf(name: string): number | null {
  const m = /^(\d{1,20})\.json$/.exec(name);
  if (!m) return null;
  const value = Number(m[1]);
  return Number.isFinite(value) ? value : null;
}
