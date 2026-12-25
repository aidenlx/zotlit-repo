export interface PdfLocator {
  readonly kind: "pdf";
  readonly pageIndex: number;
  /** The page after `pageIndex`, when the text goes over a page end. */
  readonly endPageIndex?: number;
  /** In points from the bottom of the page. */
  readonly top?: number;
  /** Where the text starts among the text of its page, from 0 to 1. */
  readonly at?: number;
  /** The MD5 of the file that the text comes from. */
  readonly md5?: string;
}

/** Where a text was. It can be wrong after the file changes: the text decides. */
export type LocatorHint =
  | PdfLocator
  | { readonly kind: "epub"; readonly cfi: string }
  | { readonly kind: "snapshot"; readonly selector: string };

/** A TextQuoteSelector of the W3C Web Annotation Data Model, and where the text was. */
export interface DurableAnchor<Hint extends LocatorHint = LocatorHint> {
  readonly exact: string;
  readonly prefix: string;
  readonly suffix: string;
  readonly hint: Hint;
  /** The words of `exact` that a search found. */
  readonly terms?: readonly string[];
}

export type PageQualityStatus =
  | "read"
  | "scanned-no-text"
  | "broken-cmap"
  | "failed";

export type UnresolvableReason =
  | "scanned-no-text"
  | "broken-cmap"
  | "page-failed"
  | "text-removed";

export type AnchorResolution<Place> =
  /** The text as it was, where it was. */
  | { readonly status: "exact"; readonly place: Place }
  /** The text at another place, or a text that differs a little. */
  | { readonly status: "relocated"; readonly place: Place }
  | {
      readonly status: "ambiguous";
      readonly candidates: readonly [Place, Place, ...Place[]];
    }
  | { readonly status: "unresolvable"; readonly reason: UnresolvableReason };
