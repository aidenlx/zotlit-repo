import { describe, expect, it } from "vitest";

import {
  hasNoteIdentity,
  stampNoteIdentity,
  withNoteIdentity,
} from "./note-identity.ts";

const literature = { kind: "literature-note", key: "ABCD2345" } as const;
const imported = { kind: "imported-note", key: "NOTE2345" } as const;

describe("stampNoteIdentity", () => {
  it("leaves only zotero-key on a Literature Note", () => {
    const fm: Record<string, unknown> = {
      title: "A study",
      "zotero-note-key": "NOTE2345",
      "zotero-key": "OLDK2345",
    };
    stampNoteIdentity(fm, literature);
    expect(fm, "a file holds one Zotero identity key").toEqual({
      title: "A study",
      "zotero-key": "ABCD2345",
    });
    expect(Object.keys(fm)).toEqual(["title", "zotero-key"]);
  });

  it("leaves only zotero-note-key on an Imported Note", () => {
    const fm: Record<string, unknown> = {
      date: "2024-01-01",
      "zotero-key": "ABCD2345",
    };
    stampNoteIdentity(fm, imported);
    expect(fm, "a file holds one Zotero identity key").toEqual({
      date: "2024-01-01",
      "zotero-note-key": "NOTE2345",
    });
  });
});

describe("hasNoteIdentity", () => {
  it.each([
    [{ "zotero-key": "ABCD2345" }, true],
    [{ "zotero-note-key": "NOTE2345" }, true],
    [{ "zotero-note-key": "" }, true],
    [{ "ZOTERO-NOTE-KEY": "NOTE2345" }, false],
  ])("reads %j as %s", (frontmatter, expected) => {
    expect(hasNoteIdentity(frontmatter)).toBe(expected);
  });
});

describe("withNoteIdentity", () => {
  it.each([
    ["a quoted key", '---\n"zotero-note-key": NOTE2345\n---\nBody'],
    ["a null value", "---\nzotero-note-key: null\n---\nBody"],
    [
      "a key after a comment",
      "---\n# imported\nzotero-note-key: NOTE2345 # from Zotero\n---\nBody",
    ],
    ["Windows line endings", "---\r\nzotero-note-key: NOTE2345\r\n---\r\nBody"],
    [
      "invalid YAML",
      "---\nzotero-note-key: NOTE2345\ntitle: [unclosed\n---\nBody",
    ],
    ["zotero-key", "---\nzotero-key: OTHR2345\n---\nBody"],
  ])("leaves a file with %s", (_, text) => {
    expect(
      withNoteIdentity(text, literature),
      "a file holds one Zotero identity key",
    ).toBe(text);
  });

  it.each([
    ["JSON", '---\n{"title": "A study"}\n---\nBody'],
    ["a flow map", "---\n{\n  title: A study\n}\n---\nBody"],
    ["an empty flow map", "---\n{}\n---\nBody"],
    ["null", "---\nnull\n---\nBody"],
    ["each line indented", "---\n  title: A study\n  year: 2020\n---\nBody"],
  ])("leaves a file whose properties are %s", (_, text) => {
    expect(
      withNoteIdentity(text, literature),
      "one more line would make the properties unreadable",
    ).toBe(text);
  });

  it.each([
    [
      "a nested key",
      "---\nmeta:\n  zotero-note-key: NOTE2345\n---\nBody",
      "---\nmeta:\n  zotero-note-key: NOTE2345\nzotero-key: ABCD2345\n---\nBody",
    ],
    [
      "a space after the closing line",
      "---\ntitle: A study\n--- \nBody\n---\n",
      "---\ntitle: A study\nzotero-key: ABCD2345\n--- \nBody\n---\n",
    ],
    [
      "a tab after the closing line",
      "---\r\ntitle: A study\r\n---\t\r\nBody",
      "---\r\ntitle: A study\r\nzotero-key: ABCD2345\r\n---\t\r\nBody",
    ],
    [
      "the key only in the body",
      "zotero-note-key: NOTE2345\n",
      "---\nzotero-key: ABCD2345\n---\nzotero-note-key: NOTE2345\n",
    ],
    [
      "a byte order mark, which it removes",
      "\uFEFF---\ntitle: A study\n---\nBody",
      "---\ntitle: A study\nzotero-key: ABCD2345\n---\nBody",
    ],
  ])("adds zotero-key to a file with %s", (_, before, after) => {
    expect(withNoteIdentity(before, literature)).toBe(after);
  });

  it("adds zotero-note-key for an Imported Note", () => {
    expect(withNoteIdentity("---\ndate: 2024\n---\nBody", imported)).toBe(
      "---\ndate: 2024\nzotero-note-key: NOTE2345\n---\nBody",
    );
  });
});
