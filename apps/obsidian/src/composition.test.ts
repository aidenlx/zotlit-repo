import { expect, it } from "vitest";

import { serviceOrder } from "@zotlit/plugin-shell/obsidian/compose.ts";
import type { ServiceGroup } from "@zotlit/plugin-shell/obsidian/feature.ts";

import { features } from "./features.ts";

it("starts every desktop service that reads the Zotero folders after the library source, so none of them takes the folders of the file source by default", () => {
  const order = serviceOrder(features);
  const groups = features.flatMap(
    (feature): readonly ServiceGroup[] => feature.services,
  );
  const source = order.indexOf("LibrarySource");
  const readsNoFolders = ["ZoteroLocalApi"];
  const readers = groups
    .filter(
      (group) =>
        !["LibrarySource", "ZoteroFileSource", ...readsNoFolders].includes(
          group.name,
        ) &&
        group.requires.some((tag) => String(tag.key).includes("ZoteroPref")),
    )
    .map((group) => group.name);
  expect(source).toBeGreaterThanOrEqual(0);
  expect(readers.filter((name) => order.indexOf(name) < source)).toEqual([]);
});
