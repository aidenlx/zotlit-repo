import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { itemSnapshotSchema } from "@zotlit/zotero-reads/contract/snapshot/schema.ts";

import book from "./samples/generated/book.json" with { type: "json" };
import conferencePaper from "./samples/generated/conference-paper.json" with { type: "json" };
import journalArticle from "./samples/generated/journal-article.json" with { type: "json" };
import thesis from "./samples/generated/thesis.json" with { type: "json" };

describe("the bundled sample Items", () => {
  it.each([
    ["book", book],
    ["conference paper", conferencePaper],
    ["journal article", journalArticle],
    ["thesis", thesis],
  ])("the %s is an Item Snapshot", (_, sample) => {
    expect(Schema.is(itemSnapshotSchema)(sample)).toBe(true);
  });
});
