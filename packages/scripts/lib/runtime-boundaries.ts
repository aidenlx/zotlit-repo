import type { ModuleBoundary } from "./runtime-check.ts";

export const MODULE_BOUNDARIES: readonly ModuleBoundary[] = [
  {
    scope: ["packages/library-view/src/*/library/**/*.{ts,tsx}"],
    zone: "desktop",
    forbid: [
      "node:sqlite",
      "@types/node/sqlite.d.ts",
      "@types/node-24/sqlite.d.ts",
      "packages/drizzle-sqlite-wasm/",
      "node_modules/@sqlite.org/sqlite-wasm/",
      "packages/db/src/client/wasm.ts",
      "packages/db/src/desktop/node-client.ts",
    ],
    rule: "The Library View reads the Zotero database only through ZoteroReads, which picks the Read Mode, so it opens no database of its own.",
  },
];
