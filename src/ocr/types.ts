/**
 * OCR 的数据形状。
 *
 * 坐标一律是「归一化页坐标」——与 getPageGeom 完全一致（scale=1 的视口、原点左上、
 * 单位 PDF 点）。这样 OCR 出来的文字和 PDF 自带文字层可以走同一套选区算法、
 * 同一套锚点，识别结果不是另一条平行实现，而是给这一页补上了缺的那层字。
 */
import type { TextItemLike } from '../core/selection';

/** 识别出的一个词/字块：bbox 为归一化页坐标，conf 为 0–100 */
export interface OcrWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  conf: number;
}

export interface OcrPage {
  page: number;
  /** 页面在 PDF 点空间的尺寸，用于校验缓存是否对得上 */
  width: number;
  height: number;
  /** 直接喂给选区算法的文本项（一词一项，保留词间空隙） */
  items: TextItemLike[];
  /** 带置信度的词，供界面标出「待核对」 */
  words: OcrWord[];
  /** 整页平均置信度 */
  confidence: number;
  /** 识别时用的语言与版面模式，便于排查 */
  lang: string;
  psm: number;
  /** 识别耗时（毫秒），只在当次会话里有用 */
  elapsed: number;
  at: number;
}

export interface OcrProgress {
  page: number;
  /** 0–1 */
  ratio: number;
  stage: string;
}
