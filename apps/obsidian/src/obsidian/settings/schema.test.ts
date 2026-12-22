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

  it("keeps the Zotero profile and data folders out of the synced settings", () => {
    const zoteroLocation =
      /zotero.*(?:dir|directory|folder|path|profile|location|home)|(?:profile|data)-?(?:dir|directory|folder|path)|sqlite/i;
    expect(
      Object.keys(schema.fields).filter((key) => zoteroLocation.test(key)),
    ).toEqual([]);
  });
});
