import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

/**
 * pdf.js 4.8+ 的 worker 里用了 Uint8Array.prototype.toHex（Chrome 140+ 才有）。
 * Android WebView 与部分 WebView2 落后于该版本时会抛「a.toHex is not a function」，
 * 因此引擎缺少该方法时，用一个「先打补丁、再动态 import 真正的 worker」的包装模块作为 worker 源。
 * 为什么不升到 pdf.js 5：5.x 还依赖 Map.getOrInsertComputed（Chrome 141+），老 WebView 更撑不住。
 */
const WORKER_POLYFILL = `
if (!Map.prototype.getOrInsert) {
  Object.defineProperty(Map.prototype, 'getOrInsert', { configurable: true, writable: true, value: function (k, v) {
    if (this.has(k)) return this.get(k); this.set(k, v); return v;
  } });
}
if (!Map.prototype.getOrInsertComputed) {
  Object.defineProperty(Map.prototype, 'getOrInsertComputed', { configurable: true, writable: true, value: function (k, fn) {
    if (this.has(k)) return this.get(k); var v = fn(k); this.set(k, v); return v;
  } });
}
if (!Uint8Array.prototype.toHex) {
  Object.defineProperty(Uint8Array.prototype, 'toHex', { configurable: true, writable: true, value: function () {
    var s = '', hex = '0123456789abcdef';
    for (var i = 0; i < this.length; i++) s += hex[this[i] >> 4] + hex[this[i] & 15];
    return s;
  } });
}
if (!Uint8Array.prototype.toBase64) {
  Object.defineProperty(Uint8Array.prototype, 'toBase64', { configurable: true, writable: true, value: function () {
    var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', out = '';
    for (var i = 0; i < this.length; i += 3) {
      var b0 = this[i], b1 = this[i + 1], b2 = this[i + 2];
      out += A[b0 >> 2] + A[((b0 & 3) << 4) | ((b1 || 0) >> 4)];
      out += b1 === undefined ? '=' : A[((b1 & 15) << 2) | ((b2 || 0) >> 6)];
      out += b2 === undefined ? '=' : A[b2 & 63];
    }
    return out;
  } });
}
`;

function buildWorkerSrc(): string {
  try {
    // blob 里没有相对路径基准，必须用绝对地址（dev 下 ?url 返回的是 /node_modules/... 根相对路径）
    const absolute = new URL(workerUrl, window.location.href).href;
    const code = `${WORKER_POLYFILL}\nimport(${JSON.stringify(absolute)});`;
    return URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  } catch {
    return workerUrl;
  }
}

// 全局唯一一处配置 pdf.js worker；其余模块一律从这里导入
pdfjs.GlobalWorkerOptions.workerSrc = buildWorkerSrc();

export { pdfjs };
export type PDFDocumentProxy = pdfjs.PDFDocumentProxy;
export type PDFPageProxy = pdfjs.PDFPageProxy;
