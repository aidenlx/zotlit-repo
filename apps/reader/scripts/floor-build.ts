import { fileURLToPath } from "node:url";

import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import type { EmbeddedWorkerOptions } from "@zotlit/scripts/shell/embedded-worker";
import type { AllowedUse } from "@zotlit/scripts/shell/floor-apis";
import { missingAtFloor } from "@zotlit/scripts/shell/floor-apis";

import { READER_FLOOR } from "#floor.ts";
import packageJson from "#package-manifest" with { type: "json" };

const mobileFloor = parseMobileFloor(packageJson);

export const MOBILE_FLOOR_TARGETS = mobileFloorTargets(mobileFloor);

const ALLOW: readonly AllowedUse[] = [
  {
    api: "scheduler",
    module: "effect/dist/Scheduler.js",
    reason: "Effect calls scheduler.postTask only when it is a function",
  },
  {
    api: "Uint8Array.prototype.toHex",
    module: "effect/dist/encoding/Hex.js",
    reason: "Effect calls toHex only when it is a function",
  },
  {
    api: "Element.prototype.moveBefore",
    module: "preact/dist/preact.mjs",
    reason: "Preact calls moveBefore only when Element.prototype has it",
  },
  {
    api: "Float16Array",
    module: "pdfjs/dist/pdf.mjs",
    reason: "pdf.js tests typeof Float16Array and falls back to Float32Array",
  },
  {
    api: "Temporal",
    module: "pdfjs/dist/pdf_viewer.mjs",
    reason: "pdf.js reads Temporal only when globalThis has it",
  },
];

export const READER_FLOOR_APIS = {
  missing: missingAtFloor(mobileFloor),
  allow: ALLOW,
};

export function floorPieceRoot(mode: string): EmbeddedWorkerOptions {
  const isProd = mode === "production";
  return {
    id: "virtual:floor-piece",
    entry: { fills: READER_FLOOR, from: import.meta.filename },
    runtime: RUNTIMES.webWorker,
    form: "deflated",
    notices: {
      fallbacks: fileURLToPath(
        new URL("../../../licences/manifest.json", import.meta.url),
      ),
    },
    config: {
      mode,
      define: { "process.env.NODE_ENV": JSON.stringify(mode) },
      minify: isProd,
      sourcemap: isProd ? false : "inline",
      target: MOBILE_FLOOR_TARGETS,
    },
  };
}
