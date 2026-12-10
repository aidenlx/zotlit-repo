import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

export const READER_FLOOR: Floor = {
  "core-js/modules/es.async-disposable-stack.constructor": [
    "AsyncDisposableStack",
  ],
  "core-js/modules/es.disposable-stack.constructor": ["DisposableStack"],
  "core-js/modules/es.error.is-error": ["Error.isError"],
  "core-js/modules/es.map.get-or-insert": ["Map.prototype.getOrInsert"],
  "core-js/modules/es.map.get-or-insert-computed": [
    "Map.prototype.getOrInsertComputed",
  ],
  "core-js/modules/es.math.sum-precise": ["Math.sumPrecise"],
  "core-js/modules/es.regexp.escape": ["RegExp.escape"],
  "core-js/modules/es.suppressed-error.constructor": ["SuppressedError"],
  "core-js/modules/es.symbol.async-dispose": ["Symbol.asyncDispose"],
  "core-js/modules/es.symbol.dispose": ["Symbol.dispose"],
  "core-js/modules/es.uint8-array.from-base64": ["Uint8Array.fromBase64"],
  "core-js/modules/es.uint8-array.to-base64": ["Uint8Array.prototype.toBase64"],
  "core-js/modules/es.weak-map.get-or-insert": [
    "WeakMap.prototype.getOrInsert",
  ],
  "core-js/modules/es.weak-map.get-or-insert-computed": [
    "WeakMap.prototype.getOrInsertComputed",
  ],
};
