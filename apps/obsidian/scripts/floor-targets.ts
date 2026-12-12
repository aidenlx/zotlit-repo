import { resolve } from "node:path";

import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import type { AllowedUse } from "@zotlit/scripts/shell/floor-apis";
import { missingAtFloor, NO_FILLS } from "@zotlit/scripts/shell/floor-apis";

import packageJson from "../package.json" with { type: "json" };

const packageRoot = resolve(import.meta.dirname, "..");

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
  roots: ["src/zt-main.ts", "src/obsidian/below-floor.ts"].map((path) =>
    resolve(packageRoot, path),
  ),
};

export const ZOTLIT_WORKER_FLOOR_APIS = { missing, allow: EFFECT_ALLOW };

const CLOUD_LINE_ALLOW: readonly AllowedUse[] = [
  {
    api: "Uint8Array.prototype.toBase64",
    module: "effect/dist/encoding/Base64Url.js",
    reason:
      "Effect calls toBase64 only when it is a function; the account code that encodes with Base64Url ships only in a build with a cloud line",
    uses: 1,
  },
];

export const zotlitFloorApis = (cloudLine: string | null) => ({
  missing,
  allow: [
    ...(cloudLine === null ? [] : CLOUD_LINE_ALLOW),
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
});
