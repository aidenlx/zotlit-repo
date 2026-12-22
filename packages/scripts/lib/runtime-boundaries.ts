import type { ModuleBoundary } from "./runtime-check.ts";

/** The packages, from the workspace root, that give the types of files such as .sql. */
export const CONTENT_MAPPERS = ["./packages/db"];

export const MODULE_BOUNDARIES: readonly ModuleBoundary[] = [
  {
    scope: ["packages/library-view/src/*/library/**/*.{ts,tsx}"],
    zone: "desktop",
    forbid: [
      "node:sqlite",
      "@types/node/sqlite.d.ts",
      "@types/node-24/sqlite.d.ts",
      "packages/sqlite/src/desktop/",
      "packages/sqlite/src/wasm.ts",
      "packages/sqlite/src/sqlite-wasm.ts",
      "node_modules/@sqlite.org/sqlite-wasm/",
      "packages/db/src/desktop/node-client.ts",
    ],
    rule: "The Library View reads the Zotero database only through ZoteroReads, which picks the Read Mode, so it opens no database of its own.",
  },
];
