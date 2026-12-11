import { describe, expect, it } from "vitest";

import { catalogKeyProblems, companionNameProblems } from "./public-copy.ts";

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
      "docs_hero_title: the docs site keeps its docs_* messages in messages/ of aidenlx/zotlit-site (ZotLit Home ADR 0011). Add it there, and remove this key from every locale in messages/.",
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
          path: "messages/en.json",
          text: "Install ZotLit Companion, the Zotero add-on. The Companion keeps Zotero's database readable.",
        },
      ]),
    ).toEqual([]);
  });
});
