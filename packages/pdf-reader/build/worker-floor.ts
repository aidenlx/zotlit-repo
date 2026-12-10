import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

export const WORKER_FLOOR: Floor = {
  globals: [],
  statics: [
    ["Math", "sumPrecise"],
    ["Uint8Array", "fromBase64"],
  ],
  methods: [
    ["Map", "getOrInsert"],
    ["Map", "getOrInsertComputed"],
    ["WeakMap", "getOrInsert"],
    ["WeakMap", "getOrInsertComputed"],
    ["Uint8Array", "toHex"],
  ],
};

export const WORKER_FILLS = [
  "core-js/modules/es.map.get-or-insert",
  "core-js/modules/es.map.get-or-insert-computed",
  "core-js/modules/es.math.sum-precise",
  "core-js/modules/es.uint8-array.from-base64",
  "core-js/modules/es.uint8-array.to-hex",
  "core-js/modules/es.weak-map.get-or-insert",
  "core-js/modules/es.weak-map.get-or-insert-computed",
];
