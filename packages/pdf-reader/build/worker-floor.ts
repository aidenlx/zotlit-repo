import type { Floor } from "@zotlit/plugin-kernel/worker/fills.ts";
import type { AllowedUse } from "@zotlit/scripts/shell/floor-apis";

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

export const WORKER_ALLOW: readonly AllowedUse[] = [
  {
    api: "ImageDecoder",
    module: "pdfjs/dist/pdf.worker.mjs",
    reason: "pdf.js tests typeof ImageDecoder and decodes in JavaScript without it",
    uses: 4,
  },
  {
    api: "Float16Array",
    module: "pdfjs/dist/pdf.worker.mjs",
    reason: "pdf.js tests typeof Float16Array and falls back to Float32Array",
    uses: 2,
  },
];
