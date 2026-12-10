import { fileURLToPath } from "node:url";

import {
  mobileFloorTargets,
  parseMobileFloor,
} from "@zotlit/scripts/obsidian-manifest";
import { RUNTIMES } from "@zotlit/scripts/runtime-table";
import type { EmbeddedWorkerOptions } from "@zotlit/scripts/shell/embedded-worker";

import { READER_FLOOR } from "#floor.ts";
import packageJson from "#package-manifest" with { type: "json" };

export const MOBILE_FLOOR_TARGETS = mobileFloorTargets(
  parseMobileFloor(packageJson),
);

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
