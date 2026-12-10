import type { Floor } from "./fills.ts";

export const ZOTLIT_FLOOR: Floor = {
  "core-js/actual/async-disposable-stack": ["AsyncDisposableStack"],
  "core-js/actual/disposable-stack": ["DisposableStack", "SuppressedError"],
  "core-js/actual/error/is-error": ["Error.isError"],
  "core-js/actual/iterator": [
    "Iterator",
    ...[
      "map",
      "filter",
      "take",
      "drop",
      "flatMap",
      "reduce",
      "toArray",
      "forEach",
      "some",
      "every",
      "find",
    ].map((name) => `Iterator.prototype.${name}`),
  ],
  "core-js/actual/regexp/escape": ["RegExp.escape"],
  "core-js/actual/set": [
    "Set.prototype.union",
    "Set.prototype.intersection",
    "Set.prototype.difference",
    "Set.prototype.symmetricDifference",
    "Set.prototype.isSubsetOf",
    "Set.prototype.isSupersetOf",
    "Set.prototype.isDisjointFrom",
  ],
  "core-js/actual/symbol/async-dispose": ["Symbol.asyncDispose"],
  "core-js/actual/symbol/dispose": ["Symbol.dispose"],
  "temporal-polyfill/global": ["Temporal"],
  "urlpattern-polyfill": ["URLPattern"],
};
