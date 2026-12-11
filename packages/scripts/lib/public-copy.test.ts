import { describe, expect, it } from "vitest";

import { cliKeyProblems, companionNameProblems } from "./public-copy.ts";

describe("cliKeyProblems", () => {
  it("names each key of CLI text and passes the other keys", () => {
    expect(
      cliKeyProblems(["cli_query_help", "settings_title", "zotero.cli_x"]),
    ).toEqual([
      "cli_query_help: write the text of a zotlit:* command as an English literal beside its handler (apps/obsidian/policies/cli-text.md), and remove this key from every locale in messages/.",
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
      'messages/en.json:2: write "ZotLit Companion" for "Zotero Companion" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion"; policies/vocabulary.md).',
      'messages/en.json:3: write "ZotLit Companion" for "companion plugin" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion"; policies/vocabulary.md).',
      'messages/en.json:3: write "ZotLit Companion" for "Zotero companion" ("ZotLit Companion, the Zotero add-on" at its first mention, then "the Companion"; policies/vocabulary.md).',
    ]);
  });

  it("passes the names that the vocabulary keeps", () => {
    expect(
      companionNameProblems([
        {
          path: "apps/docs/content/docs/index.mdx",
          text: "Install ZotLit Companion, the Zotero add-on. The Companion keeps Zotero's database readable.",
        },
      ]),
    ).toEqual([]);
  });
});
