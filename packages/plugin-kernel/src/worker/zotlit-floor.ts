import type { Floor } from "./fills.ts";

export const ZOTLIT_FLOOR: Floor = {
  globals: [
    "Temporal",
    "URLPattern",
    "DisposableStack",
    "AsyncDisposableStack",
    "SuppressedError",
    "Iterator",
  ],
  statics: [
    ["Symbol", "dispose"],
    ["Symbol", "asyncDispose"],
    ["RegExp", "escape"],
    ["Error", "isError"],
  ],
  methods: [
    ...[
      "union",
      "intersection",
      "difference",
      "symmetricDifference",
      "isSubsetOf",
      "isSupersetOf",
      "isDisjointFrom",
    ].map((name) => ["Set", name] as const),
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
    ].map((name) => ["Iterator", name] as const),
  ],
};
