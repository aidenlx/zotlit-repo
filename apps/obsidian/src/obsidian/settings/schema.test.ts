import { Exit, Schema } from "effect";
import { describe, expect, it } from "vitest";

import { defaults, schema } from "./schema.ts";

describe("schema/defaults invariants", () => {
  it("defaults satisfy the schema", () => {
    expect(Exit.isSuccess(Schema.decodeExit(schema)(defaults))).toBe(true);
  });

  it("trims frontmatter fields and requires unique keys", () => {
    const entry = schema.fields["note.frontmatter-fields"];
    const result = Schema.decodeSync(entry)([
      {
        key: " title ",
        expr: " zt.title ",
        merge: "replace",
        language: "liquid",
      },
    ]);

    expect(result).toEqual([
      { key: "title", expr: "zt.title", merge: "replace", language: "liquid" },
    ]);

    expect(
      Exit.isSuccess(
        Schema.decodeExit(entry)([
          {
            key: "title",
            expr: "zt.title",
            merge: "replace",
            language: "liquid",
          },
          {
            key: "title",
            expr: "zt.shortTitle",
            merge: "keep",
            language: "liquid",
          },
        ]),
      ),
    ).toBe(false);
  });

  it("requires frontmatter merge strategy", () => {
    expect(
      Exit.isSuccess(
        Schema.decodeExit(schema.fields["note.frontmatter-fields"])([
          { key: "title", expr: "zt.title", language: "liquid" },
        ]),
      ),
    ).toBe(false);
  });

  it("requires frontmatter language", () => {
    expect(
      Exit.isSuccess(
        Schema.decodeExit(schema.fields["note.frontmatter-fields"])([
          { key: "title", expr: "zt.title", merge: "replace" },
        ]),
      ),
    ).toBe(false);
  });

  it("keeps Profile documents and Pack records out of settings", () => {
    expect(schema.fields).not.toHaveProperty("note.profiles");
    expect(schema.fields).not.toHaveProperty("note.template-pack-installs");
    expect(
      Schema.decodeSync(schema.fields["note.default-profile"])({
        ...defaults["note.default-profile"],
        document: "old.md",
      }),
    ).not.toHaveProperty("document");
  });

  it("keeps the Zotero profile and data folders out of the synced settings", () => {
    const zoteroLocation =
      /zotero.*(?:dir|directory|folder|path|profile|location|home)|(?:profile|data)-?(?:dir|directory|folder|path)|sqlite/i;
    expect(
      Object.keys(schema.fields).filter((key) => zoteroLocation.test(key)),
    ).toEqual([]);
  });

  it("keeps every built-in default Profile binding total", () => {
    const entry = schema.fields["note.default-profile"];

    expect(defaults["note.default-profile"]).toEqual({
      bindings: {
        "note.literature-folder": "literatures",
        "citation.references-style": null,
        "note.import-folder": "zotero_notes",
        "note.import-colored-highlights": false,
        "note.import-annotations-as-template": false,
      },
    });
    expect(Exit.isSuccess(Schema.decodeExit(entry)({}))).toBe(false);
    expect(
      Exit.isSuccess(
        Schema.decodeExit(entry)({
          document: "literature-note.md",
          bindings: defaults["note.default-profile"].bindings,
        }),
      ),
    ).toBe(true);
    expect(Exit.isSuccess(Schema.decodeExit(entry)({ document: "   " }))).toBe(
      false,
    );
  });
});
