import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

export const READER_FLOOR: Floor = {
  "core-js/modules/es.async-disposable-stack.constructor": [
    "AsyncDisposableStack",
  ],
  "core-js/modules/es.disposable-stack.constructor": ["DisposableStack"],
  "core-js/modules/es.error.is-error": ["Error.isError"],
  "core-js/modules/es.suppressed-error.constructor": ["SuppressedError"],
  "core-js/modules/es.symbol.async-dispose": ["Symbol.asyncDispose"],
  "core-js/modules/es.symbol.dispose": ["Symbol.dispose"],
};
