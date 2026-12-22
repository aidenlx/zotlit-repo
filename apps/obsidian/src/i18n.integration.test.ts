import { expect, test } from "vitest";

import { LANGUAGE_PACK_LIMITS } from "@zotlit/obsidian-i18n";
import { catalog } from "@zotlit/plugin-messages/catalog.ts";
import basePack from "@zotlit/plugin-messages/en.json";

test("the plugin pack contains its shared labels and fits the runtime cap", () => {
  expect(basePack.messages).toMatchObject({
    workbench_title: "Template workbench",
    workbench_tab_match: "Match",
  });
  expect(basePack.messages).not.toHaveProperty(["zotero.menu_file.label"]);
  expect(basePack.messages).toHaveProperty(["zotero.prefs_notify_section"]);
  expect(
    Object.keys(basePack.messages).filter((key) =>
      ["dev_replica_benchmark_", "reader_", "pdf_reader_"].some((prefix) =>
        key.startsWith(prefix),
      ),
    ),
    "Another host's messages are in the Obsidian pack: add their prefix to EXCLUDE_MESSAGE_PREFIXES in packages/plugin-messages/scripts/language-pack-options.ts",
  ).toEqual([]);
  expect(Object.keys(basePack.messages).length).toBeLessThanOrEqual(
    LANGUAGE_PACK_LIMITS.messages,
  );
  expect(catalog).toEqual({
    baseLocale: "en",
    packs: { "zh-CN": { fileName: "zh-CN.json" } },
  });
});
