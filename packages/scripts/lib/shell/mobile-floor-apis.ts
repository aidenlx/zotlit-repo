export interface PlatformFloor {
  readonly platform: string;
  readonly version: string;
  readonly missing: readonly string[];
  readonly presentDespiteCoreJs: readonly string[];
}

// Made on 2026-12-24 without a device at the floor: feature detection in a
// window and a Worker of Playwright's desktop WebKit 26.0, WebKit 26.4 and
// Chromium 149.0.7827.55, compared with `safari_ios` and `webview_android` of
// MDN browser-compat-data 8.1.14. The compat data wins: desktop WebKit has
// `requestIdleCallback`, and its 26.0 build has `Iterator.concat` (Safari 26.4).
//
// `missing` adds to the core-js-compat list; `presentDespiteCoreJs` takes away.
// `Error.isError` stays missing: on iOS it is false for a `DOMException`.
export const MOBILE_FLOOR_APIS = {
  ios: {
    platform: "iOS",
    version: "26.2",
    missing: [
      "requestIdleCallback",
      "Window.prototype.requestIdleCallback",
      "scheduler",
      "ImageDecoder",
      "CloseWatcher",
      "Element.prototype.moveBefore",
      "Temporal",
      "Symbol.dispose",
      "Symbol.asyncDispose",
      "DisposableStack",
      "AsyncDisposableStack",
      "SuppressedError",
    ],
    presentDespiteCoreJs: [
      "Array.prototype.includes",
      "Iterator.prototype.drop",
      "Iterator.prototype.take",
      "Math.sumPrecise",
      "RegExp.escape",
    ],
  },
  androidWebView: {
    platform: "Android System WebView",
    version: "149",
    missing: [],
    presentDespiteCoreJs: [
      "Iterator.prototype.drop",
      "Iterator.prototype.take",
      "Math.sumPrecise",
    ],
  },
} as const satisfies Record<string, PlatformFloor>;
