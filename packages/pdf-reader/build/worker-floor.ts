import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";

export const WORKER_FLOOR: Floor = {
  "core-js/modules/es.map.get-or-insert": ["Map.prototype.getOrInsert"],
  "core-js/modules/es.map.get-or-insert-computed": [
    "Map.prototype.getOrInsertComputed",
  ],
  "core-js/modules/es.math.sum-precise": ["Math.sumPrecise"],
  "core-js/modules/es.uint8-array.from-base64": ["Uint8Array.fromBase64"],
  "core-js/modules/es.uint8-array.to-hex": ["Uint8Array.prototype.toHex"],
  "core-js/modules/es.weak-map.get-or-insert": [
    "WeakMap.prototype.getOrInsert",
  ],
  "core-js/modules/es.weak-map.get-or-insert-computed": [
    "WeakMap.prototype.getOrInsertComputed",
  ],
};
