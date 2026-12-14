/**
 * 老引擎补齐 pdf.js 用到的较新集合/字节方法（Chrome 140 前后才有的 API）。
 * 必须在 pdf.js 之前求值：main.tsx 里作为第一个 import。
 * 原生已支持时全部跳过，不改变标准行为。worker 侧的同名补丁见 renderers/pdf/pdfjs.ts。
 */

const hexChar = '0123456789abcdef';

function define(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, { configurable: true, writable: true, value });
}

function installMapMethods(): void {
  const proto = Map.prototype as unknown as Record<string, unknown>;
  if (typeof proto.getOrInsert !== 'function') {
    define(proto, 'getOrInsert', function getOrInsert(this: Map<unknown, unknown>, key: unknown, value: unknown) {
      if (this.has(key)) return this.get(key);
      this.set(key, value);
      return value;
    });
  }
  if (typeof proto.getOrInsertComputed !== 'function') {
    define(proto, 'getOrInsertComputed', function getOrInsertComputed(
      this: Map<unknown, unknown>,
      key: unknown,
      compute: (k: unknown) => unknown,
    ) {
      if (this.has(key)) return this.get(key);
      const value = compute(key);
      this.set(key, value);
      return value;
    });
  }
  const weak = WeakMap.prototype as unknown as Record<string, unknown>;
  if (typeof weak.getOrInsert !== 'function') {
    define(weak, 'getOrInsert', function getOrInsert(this: WeakMap<object, unknown>, key: object, value: unknown) {
      if (this.has(key)) return this.get(key);
      this.set(key, value);
      return value;
    });
  }
}

function installUint8ArrayMethods(): void {
  const proto = Uint8Array.prototype as unknown as Record<string, unknown>;
  if (typeof proto.toHex !== 'function') {
    define(proto, 'toHex', function toHex(this: Uint8Array) {
      let out = '';
      for (let i = 0; i < this.length; i++) {
        const b = this[i]!;
        out += hexChar[b >> 4]! + hexChar[b & 15]!;
      }
      return out;
    });
  }
}

installMapMethods();
installUint8ArrayMethods();

export {};
