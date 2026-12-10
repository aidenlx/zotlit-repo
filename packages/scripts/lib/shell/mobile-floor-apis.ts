export interface PlatformFloor {
  readonly platform: string;
  readonly version: string;
  readonly missing: readonly string[];
  readonly present: readonly string[];
}

const ITERATOR_HELPERS = [
  "drop",
  "every",
  "filter",
  "find",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "some",
  "take",
].map((name) => `Iterator.prototype.${name}`);

// A key is a global (`Temporal`), a static (`Math.sumPrecise`) or a method
// (`Map.prototype.getOrInsert`).
// `missing`: probed with feature detection on an iPhone SE with iOS 18.6 and on
// Android System WebView 133.0.6943.0, on 2026-12-10.
// `present`: core-js-compat lists a fix for these at the floor, and the API
// exists there (MDN browser-compat-data): a use of one needs no fill.
// Measure both lists again when a mobileFloor moves.
export const MOBILE_FLOOR_APIS = {
  ios: {
    platform: "iOS",
    version: "18.6",
    missing: [
      "requestIdleCallback",
      "Window.prototype.requestIdleCallback",
      "scheduler",
      "Document.prototype.caretPositionFromPoint",
      "ImageDecoder",
      "navigation",
      "CloseWatcher",
      "Element.prototype.moveBefore",
      "URLPattern",
      "Temporal",
      "Symbol.dispose",
      "DisposableStack",
      "AsyncDisposableStack",
      "SuppressedError",
      "Map.prototype.getOrInsertComputed",
      "WeakMap.prototype.getOrInsert",
      "Math.sumPrecise",
    ],
    present: [
      "Array.prototype.includes",
      "Iterator.from",
      ...ITERATOR_HELPERS,
      "Set.prototype.difference",
      "Set.prototype.symmetricDifference",
      "Set.prototype.union",
      "Uint8Array.fromBase64",
      "Uint8Array.prototype.setFromBase64",
    ],
  },
  androidWebView: {
    platform: "Android System WebView",
    version: "133",
    missing: [
      "DisposableStack",
      "AsyncDisposableStack",
      "SuppressedError",
      "Error.isError",
      "RegExp.escape",
      "Map.prototype.getOrInsert",
      "Map.prototype.getOrInsertComputed",
      "WeakMap.prototype.getOrInsert",
      "WeakMap.prototype.getOrInsertComputed",
      "Math.sumPrecise",
      "Uint8Array.fromBase64",
      "Uint8Array.prototype.toBase64",
      "Uint8Array.prototype.toHex",
      "Temporal",
      "Float16Array",
      "Selection.prototype.getComposedRanges",
    ],
    present: ITERATOR_HELPERS,
  },
} as const satisfies Record<string, PlatformFloor>;
