import { expect, test } from "vitest";

import { catalog } from "@zotlit/plugin-messages/catalog.ts";
import basePack from "@zotlit/plugin-messages/en.json";

test("the plugin pack contains its shared labels and no message of another host", () => {
  expect(basePack.messages).toMatchObject({
    workbench_title: "Template workbench",
    workbench_tab_match: "Match",
  });
  expect(basePack.messages).not.toHaveProperty(["zotero.menu_file.label"]);
  expect(basePack.messages).toHaveProperty(["zotero.pane_obsidian_section"]);
  expect(
    Object.keys(basePack.messages).filter((key) =>
      ["dev_replica_benchmark_", "reader_", "pdf_reader_"].some((prefix) =>
        key.startsWith(prefix),
      ),
    ),
    "Another host's messages are in the Obsidian pack: add their prefix to EXCLUDE_MESSAGE_PREFIXES in packages/plugin-messages/scripts/language-pack-options.ts",
  ).toEqual([]);
  expect(catalog).toEqual({
    baseLocale: "en",
    translated: ["zh-CN"],
  });
});
