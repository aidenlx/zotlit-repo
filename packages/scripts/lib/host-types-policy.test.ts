import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const root = resolve(import.meta.dirname, "../../..");
const obsolete = (text: string) =>
  /"zotero-types"\s*:|zotero-types\/entries\/sandbox|zotero-types>|packages\/pdfjs-dist|"pdfjs-dist"\s*:/u.test(
    text,
  );

it("rejects the former sandbox dependency, linked PDF.js override and vendor entry", () => {
  for (const old of [
    '"zotero-types": "4.1.2"',
    '"types": ["zotero-types/entries/sandbox"]',
    '"zotero-types>pdfjs-dist": link:packages/pdfjs-dist',
    '"pdfjs-dist": { repository: "zotero-plugin-dev/zotero-pdfjs-types" }',
  ])
    expect(obsolete(old)).toBe(true);
});

it("keeps Companion host declarations in the owned package", () => {
  for (const file of [
    "apps/zotero/package.json",
    "apps/zotero/tsconfig.app.json",
    "pnpm-workspace.yaml",
    "packages/scripts/vendor-sources.ts",
    "knip.config.ts",
  ]) {
    expect(
      obsolete(readFileSync(resolve(root, file), "utf8")),
      `${file}: use @zotlit/zotero-types/host; derive new declarations from Zotero implementation`,
    ).toBe(false);
  }
  expect(existsSync(resolve(root, "packages/pdfjs-dist"))).toBe(false);
});
