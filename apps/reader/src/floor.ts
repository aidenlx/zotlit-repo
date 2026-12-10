import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

export const READER_FLOOR: Floor = {
  globals: ["DisposableStack", "AsyncDisposableStack", "SuppressedError"],
  statics: [
    ["Symbol", "dispose"],
    ["Symbol", "asyncDispose"],
    ["Error", "isError"],
    ["RegExp", "escape"],
    ["Math", "sumPrecise"],
    ["Uint8Array", "fromBase64"],
  ],
  methods: [
    ["Map", "getOrInsert"],
    ["Map", "getOrInsertComputed"],
    ["WeakMap", "getOrInsert"],
    ["WeakMap", "getOrInsertComputed"],
    ["Uint8Array", "toBase64"],
  ],
};
