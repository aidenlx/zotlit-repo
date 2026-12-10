import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import type { AllowedUse } from "@zotlit/scripts/shell/floor-apis";
import { missingAtFloor } from "@zotlit/scripts/shell/floor-apis";

import packageJson from "../package.json" with { type: "json" };

const mobileFloor = parseMobileFloor(packageJson);

export const MOBILE_FLOOR_TARGETS = mobileFloorTargets(mobileFloor);

const missing = missingAtFloor(mobileFloor);

const EFFECT_ALLOW: readonly AllowedUse[] = [
  {
    api: "scheduler",
    module: "effect/dist/Scheduler.js",
    reason: "Effect calls scheduler.postTask only when it is a function",
  },
  {
    api: "Uint8Array.prototype.toBase64",
    module: "effect/dist/encoding/Base64.js",
    reason: "Effect calls toBase64 only when it is a function",
  },
  {
    api: "Uint8Array.prototype.toHex",
    module: "effect/dist/encoding/Hex.js",
    reason: "Effect calls toHex only when it is a function",
  },
];

// The ZoteroReads Web Worker and the citation parse Worker.
export const ZOTLIT_WORKER_FLOOR_APIS = { missing, allow: EFFECT_ALLOW };

export const ZOTLIT_FLOOR_APIS = {
  missing,
  allow: [
    ...EFFECT_ALLOW,
    {
      api: "Element.prototype.moveBefore",
      module: "preact/dist/preact.mjs",
      reason: "Preact calls moveBefore only when Element.prototype has it",
    },
    {
      api: "Window.prototype.requestIdleCallback",
      module:
        "packages/annotations/src/obsidian/pdf-annotation-editor/binding.ts",
      reason: "The page label pass falls back to setTimeout",
    },
  ],
};
