import { describe, expect, it } from "vitest";

import { readCases, sources, weightOf } from "#__fixtures__/gold/cases.ts";
import { runGold } from "#__fixtures__/gold/run.ts";
import { styles } from "#__fixtures__/gold/upstream.ts";
import { readWrittenCitation } from "#worker/citation-index/pandoc.ts";

const dev = readCases("dev");
const all = [...dev, ...readCases("held-out")];
const results = await runGold(dev);

describe("the citation gold set", () => {
  it("uses a different ID for every case across both parts", () => {
    expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  });

  it.each(all)("can locate the evidence and cited works of $id", (example) => {
    const { items, target, citations } = example;
    expect(styles).toContain(example.style);
    expect(weightOf(example)).toBeTypeOf("number");
    expect(sources[example.authority.source]).toBeDefined();
    const ids = items.map(({ id }) => id);
    const exists =
      target.kind === "entry"
        ? ids.includes(target.id)
        : target.kind === "citation"
          ? citations[target.index] !== undefined
          : target.kind === "document";
    expect(exists).toBe(true);
    for (const { note, zotero } of citations) {
      const structured = zotero.items.map(({ id }) => id);
      for (const id of structured) expect(ids).toContain(id);
      expect(
        readWrittenCitation(note).map(({ citationId }) => citationId),
      ).toEqual(structured);
    }
  });

  it("scores both engines on every dev case", () => {
    expect(results.map(({ example }) => example.id)).toEqual(
      dev.map(({ id }) => id),
    );
    for (const { example, slim, zotero } of results) {
      expect(slim.output, `${example.id}: ${slim.error}`).toBeTypeOf("string");
      expect(zotero.output, `${example.id}: ${zotero.error}`).toBeTypeOf(
        "string",
      );
    }
  });
});
