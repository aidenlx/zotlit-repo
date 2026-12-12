import { expect, it } from "vitest";

import { portsToCompare } from "./client-places.ts";

it("lists each port whose client place or Zotero test changed", () => {
  expect(
    portsToCompare([
      "chrome/content/zotero/xpcom/data/notes.js",
      "chrome/locale/fr-FR/zotero/zotero.properties",
      "test/tests/tagsTest.js",
    ]),
  ).toEqual([
    {
      port: "normalizeText",
      paths: ["test/tests/tagsTest.js"],
    },
    {
      port: "strToMultipart",
      paths: ["chrome/locale/*/zotero/zotero.properties"],
    },
    {
      port: "wrapNote",
      paths: ["chrome/content/zotero/xpcom/data/notes.js"],
    },
  ]);
});

it("lists no port when no client place changed", () => {
  expect(portsToCompare(["chrome/content/zotero/xpcom/sync.js"])).toEqual([]);
});
