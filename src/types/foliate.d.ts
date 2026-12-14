/** foliate-js 的最小类型声明：只声明本项目用到的接口，避免引入 its 未发布的 d.ts */
declare module 'foliate-js/view.js' {
  export interface FoliateLocation {
    fraction?: number;
    cfi?: string;
    tocItem?: { label: string; href?: string };
  }

  export interface FoliateContents {
    index: number;
    doc: Document;
    overlayer: unknown;
  }

  export interface FoliateRenderer extends HTMLElement {
    /** 当前栏/页序号（翻页模式 1 起）与总栏/页数 */
    readonly page?: number;
    readonly pages?: number;
    setStyles(styles: string | [string, string]): void;
    getContents(): FoliateContents[];
    render?(layout?: unknown): void;
    goTo?(target: unknown): Promise<void>;
    destroy?(): void;
  }

  export interface FoliateBook {
    sections: { createDocument(): Promise<Document> }[];
    toc?: { label: string; href: string }[];
  }

  export class View extends HTMLElement {
    book?: FoliateBook;
    renderer?: FoliateRenderer;
    lastLocation?: FoliateLocation;
    open(book: unknown): Promise<void>;
    close(): void;
    init(options: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>;
    goTo(target: unknown): Promise<unknown>;
    next(distance?: number): Promise<void>;
    prev(distance?: number): Promise<void>;
    getCFI(index: number, range: Range): string;
    addAnnotation(annotation: { value: string }): Promise<unknown>;
    deleteAnnotation(annotation: { value: string }): Promise<unknown>;
    resolveCFI(cfi: string): { index: number; anchor: (doc: Document) => Range | Element | number };
  }

  export function makeBook(file: File | string): Promise<unknown>;
}

declare module 'foliate-js/overlayer.js' {
  export class Overlayer {
    add(
      value: string,
      range: Range,
      draw: (rects: DOMRect[], options?: Record<string, unknown>) => void,
      options?: Record<string, unknown>,
    ): void;
    remove(value: string): void;
    hitTest(event: MouseEvent): [string | null, Range | null];
    static highlight(rects: DOMRect[], options?: { color?: string }): void;
    static underline(rects: DOMRect[], options?: Record<string, unknown>): void;
    static outline(rects: DOMRect[], options?: Record<string, unknown>): void;
  }
}

declare module 'foliate-js/epubcfi.js' {
  export const isCFI: RegExp;
  export function parse(cfi: string): unknown;
  export function toRange(doc: Document, parts: unknown): Range;
  export function fromRange(range: Range): unknown;
}
