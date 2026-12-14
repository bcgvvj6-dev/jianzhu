/**
 * pdf.js 的 legacy 构建（Node 下可用）没有随包提供类型，这里指向主入口的类型定义。
 * 仅用于测试与脚本，不进前端产物。
 */
declare module 'pdfjs-dist/legacy/build/pdf.mjs' {
  export * from 'pdfjs-dist';
}
