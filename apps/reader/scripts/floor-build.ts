import { join, resolve } from "node:path";

import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import type { EmbeddedWorkerOptions } from "@zotlit/scripts/shell/embedded-worker";
import type { AllowedUse } from "@zotlit/scripts/shell/floor-apis";
import { missingAtFloor, NO_FILLS } from "@zotlit/scripts/shell/floor-apis";

import { READER_FLOOR } from "#floor.ts";
import packageJson from "#package-manifest" with { type: "json" };

const packageRoot = resolve(import.meta.dirname, "..");
const workspaceRoot = await getWorkspaceRoot(packageRoot);

const mobileFloor = parseMobileFloor(packageJson);

export const MOBILE_FLOOR_TARGETS = mobileFloorTargets(mobileFloor);

const ALLOW: readonly AllowedUse[] = [
  {
    api: "scheduler",
    module: "effect/dist/Scheduler.js",
    reason: "Effect calls scheduler.postTask only when it is a function",
    uses: 1,
  },
  {
    api: "Uint8Array.prototype.toHex",
    module: "effect/dist/encoding/Hex.js",
    reason: "Effect calls toHex only when it is a function",
    uses: 1,
  },
  {
    api: "Element.prototype.moveBefore",
    module: "preact/dist/preact.mjs",
    reason: "Preact calls moveBefore only when Element.prototype has it",
    uses: 1,
  },
  {
    api: "Float16Array",
    module: "pdfjs/dist/pdf.mjs",
    reason: "pdf.js tests typeof Float16Array and falls back to Float32Array",
    uses: 2,
  },
  {
    api: "Temporal",
    module: "pdfjs/dist/pdf_viewer.mjs",
    reason: "pdf.js reads Temporal only when globalThis has it",
    uses: 1,
  },
];

const missing = missingAtFloor(mobileFloor);

export const READER_FLOOR_APIS = { missing, allow: ALLOW };

export const READER_PRE_FILL_APIS = {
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
  ],
  roots: ["src/main.ts", "src/below-floor.ts"].map((path) =>
    join(packageRoot, path),
  ),
};

export function floorPieceRoot(mode: string): EmbeddedWorkerOptions {
  const isProd = mode === "production";
  return {
    id: "virtual:floor-piece",
    entry: { fills: READER_FLOOR, from: import.meta.filename },
    runtime: RUNTIMES.webWorker,
    form: "deflated",
    notices: { fallbacks: join(workspaceRoot, "licences/manifest.json") },
    config: {
      mode,
      define: { "process.env.NODE_ENV": JSON.stringify(mode) },
      minify: isProd,
      sourcemap: isProd ? false : "inline",
      target: MOBILE_FLOOR_TARGETS,
    },
  };
}
