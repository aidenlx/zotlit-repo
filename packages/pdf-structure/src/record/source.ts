import type { Rect, ZoteroChar } from "#chars.ts";

export interface PdfChar extends Omit<ZoteroChar, "rect"> {
  readonly rect: readonly number[];
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly fillColor: number | null;
  readonly renderingMode: number;
  /** The text rise, which `rect` and `baseline` do not contain. Positive for a raised character. */
  readonly rise: number;
}

export interface PdfTextItem {
  readonly type?: string;
  readonly id?: string | null;
  readonly chars?: readonly PdfChar[];
}

export interface PdfStructNode {
  readonly role?: string;
  readonly type?: string;
  readonly id?: string;
  readonly children?: readonly PdfStructNode[];
}

export interface PdfOperators {
  readonly fnArray: readonly number[];
  readonly argsArray: readonly unknown[];
}

export interface PdfAnnotation {
  readonly subtype?: string;
  readonly rect: readonly number[];
  /** A place in the same file. */
  readonly dest?: unknown;
  /** A web address. */
  readonly url?: string;
}

export interface PdfPage {
  readonly view: readonly number[];
  readonly rotate: number;
  readonly userUnit: number;
  getTextContent(options: {
    readonly includeChars: true;
    readonly includeMarkedContent: true;
  }): Promise<{ readonly items: readonly PdfTextItem[] }>;
  getStructTree(): Promise<PdfStructNode | null>;
  getOperatorList(options: {
    readonly annotationMode: number;
  }): Promise<PdfOperators>;
  getAnnotations(options: {
    readonly intent: "display";
  }): Promise<readonly PdfAnnotation[]>;
  cleanup(): unknown;
}

export interface PdfOutlineItem {
  readonly title: string;
  readonly dest: unknown;
  readonly items: readonly PdfOutlineItem[];
}

/** The part of a pdf.js document that the record reads. */
export interface PdfDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfPage>;
  getPageLabels(): Promise<readonly string[] | null>;
  /** A Map in fact. The types of pdf.js say that it is an object. */
  getMarkInfo(): Promise<unknown>;
  getOutline(): Promise<readonly PdfOutlineItem[] | null>;
  getDestination(id: string): Promise<readonly unknown[] | null>;
  getPageIndex(ref: { num: number; gen: number }): Promise<number>;
}

const MCID = /(?<=_mc)\d+$/;

/** The marked-content ID in an ID such as `p12R_mc3`, which the text and the tags have in common. */
export function mcidOf(id: string | null | undefined): number | null {
  const digits = MCID.exec(id ?? "")?.[0];
  return digits === undefined ? null : Number(digits);
}

export const rectOf = (values: readonly number[]): Rect => {
  const [x1, y1, x2, y2] = values;
  return [x1!, y1!, x2!, y2!];
};

/** To a tenth of a point. The addition turns -0 into 0, which JSON cannot keep apart. */
export const tenth = (value: number): number => Math.round(value * 10) / 10 + 0;

export const point = (value: number): number => Math.round(value) + 0;
