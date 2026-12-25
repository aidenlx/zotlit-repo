import { describe, expect, it } from "vitest";

import {
  catalogKeyProblems,
  companionNameProblems,
  duplicateKeyProblems,
  exampleNameProblems,
} from "./public-copy.ts";

describe("catalogKeyProblems", () => {
  it("names each key of CLI text or of the docs site and passes the other keys", () => {
    expect(
      catalogKeyProblems([
        "cli_query_help",
        "docs_hero_title",
        "settings_title",
        "zotero.cli_x",
      ]),
    ).toEqual([
      "cli_query_help: write the text of a zotlit:* command as an English literal beside its handler (zotlit-messages/no-message-in-cli), and remove this key from every locale in messages/.",
      "docs_hero_title: the docs site keeps its docs_* messages in messages/ of aidenlx/zotlit-site. Add it there, and remove this key from every locale in messages/.",
    ]);
  });
});

describe("duplicateKeyProblems", () => {
  it("names each key that stands twice in one object and passes a key of two objects", () => {
    expect(
      duplicateKeyProblems([
        {
          path: "messages/en.json",
          text: `{
  "a": "1",
  "zotero": { "a": { "label": "2" }, "b": { "label": "3" } },
  "a": "4"
}`,
        },
        {
          path: "messages/zh-CN.json",
          text: '{ "zotero": { "b": { "label": "1", "label": "2" } } }',
        },
      ]),
    ).toEqual([
      expect.stringMatching(/^messages\/en\.json:4: "a" /),
      expect.stringMatching(/^messages\/zh-CN\.json:1: "label" /),
    ]);
  });
});

describe("companionNameProblems", () => {
  it("names each old name of the Companion with its file and line", () => {
    expect(
      companionNameProblems([
        {
          path: "messages/en.json",
          text: '{\n  "a": "Install the Zotero Companion first",\n  "b": "the companion plugin and the ZotLit Zotero companion"\n}',
        },
      ]),
    ).toEqual([
      'messages/en.json:2: write "ZotLit Companion" for "Zotero Companion" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion").',
      'messages/en.json:3: write "ZotLit Companion" for "companion plugin" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion").',
      'messages/en.json:3: write "ZotLit Companion" for "Zotero companion" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion").',
    ]);
  });
});

describe("exampleNameProblems", () => {
  it("names each English value that calls built-in data a sample", () => {
    expect(
      exampleNameProblems({
        workbench_note: "A type with no sample keeps the item.",
        workbench_count: [
          {
            declarations: ["input count"],
            selectors: ["count"],
            match: { "count=1": "One item", "count=*": "{count} Samples" },
          },
        ],
        zotero: { menu_sample: "Open a sample" },
      }),
    ).toEqual([
      'workbench_note: write "example" for "sample" in "A type with no sample keeps the item.": public copy calls built-in data an example.',
      'workbench_count: write "example" for "sample" in "{count} Samples": public copy calls built-in data an example.',
      'zotero.menu_sample: write "example" for "sample" in "Open a sample": public copy calls built-in data an example.',
    ]);
  });

  it("passes the word in a key, an input name and the name of the sample filter", () => {
    expect(
      exampleNameProblems({
        workbench_sample_title: "Example: {sample}",
        workbench_filter_description: [
          {
            declarations: ["input sample", "input name"],
            selectors: ["name"],
            match: { "name=sample": "Selects a random item." },
          },
        ],
      }),
    ).toEqual([]);
  });
});
