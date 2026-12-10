import { fileURLToPath } from "node:url";

import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import type { AllowedUse } from "@zotlit/scripts/shell/floor-apis";
import { missingAtFloor, NO_FILLS } from "@zotlit/scripts/shell/floor-apis";

import packageJson from "../package.json" with { type: "json" };

const mobileFloor = parseMobileFloor(packageJson);

export const MOBILE_FLOOR_TARGETS = mobileFloorTargets(mobileFloor);

const missing = missingAtFloor(mobileFloor);

const EFFECT_ALLOW: readonly AllowedUse[] = [
  {
    api: "scheduler",
    module: "effect/dist/Scheduler.js",
    reason: "Effect calls scheduler.postTask only when it is a function",
    uses: 1,
  },
  {
    api: "Uint8Array.prototype.toBase64",
    module: "effect/dist/encoding/Base64.js",
    reason: "Effect calls toBase64 only when it is a function",
    uses: 1,
  },
  {
    api: "Uint8Array.prototype.toHex",
    module: "effect/dist/encoding/Hex.js",
    reason: "Effect calls toHex only when it is a function",
    uses: 1,
  },
];

// The entry of main.js runs before the fill, and the below-floor notice
// without it.
export const ZOTLIT_PRE_FILL_APIS = {
  missing,
  floor: NO_FILLS,
  allow: [
    {
      api: "Symbol.dispose",
      module: "packages/obsidian-kit/src/notice.ts",
      reason:
        "The below-floor notice loads this module, which keys a LazyNotice method on Symbol.dispose; that path disposes no LazyNotice",
      uses: 1,
    },
    {
      api: "Temporal",
      module: "packages/plugin-kernel/src/constants.ts",
      reason:
        "The below-floor notice loads this module for DOCS_SITE_URL; only the body calls stringifyInstant, after the fill",
      uses: 1,
    },
  ],
  roots: ["../src/zt-main.ts", "../src/obsidian/below-floor.ts"].map((path) =>
    fileURLToPath(new URL(path, import.meta.url)),
  ),
};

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
      uses: 1,
    },
    {
      api: "Window.prototype.requestIdleCallback",
      module:
        "packages/annotations/src/obsidian/pdf-annotation-editor/binding.ts",
      reason: "The page label pass falls back to setTimeout",
      uses: 2,
    },
  ],
};
