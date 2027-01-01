import { describe, expect, it } from "vitest";

import type { PandocCitationItem } from "./pandoc-citation.ts";
import { formatPandocCitation } from "./pandoc-citation.ts";

function item(
  citationKey: string | null,
  overrides: Partial<PandocCitationItem> = {},
): PandocCitationItem {
  return {
    citationKey,
    prefix: null,
    suffix: null,
    locator: null,
    suppressAuthor: false,
    ...overrides,
  };
}

describe("formatPandocCitation", () => {
  it("formats one complete normal Citation", () => {
    expect(formatPandocCitation([item("doe2024")])).toBe("[@doe2024]");
  });

  it("keeps Citation Items in source order", () => {
    expect(formatPandocCitation([item("doe2024"), item("wang2025")])).toBe(
      "[@doe2024; @wang2025]",
    );
  });

  it("preserves each Citation Prefix and Citation Suffix byte", () => {
    expect(
      formatPandocCitation([
        item("doe2024", { prefix: "see ", suffix: ", note 4" }),
        item("wang2025", { prefix: "compare ", suffix: " [review]" }),
      ]),
    ).toBe("[see @doe2024, note 4; compare @wang2025 [review]]");
  });

  it("formats Suppress Author on the Citation Item that requests it", () => {
    expect(
      formatPandocCitation([
        item("doe2024"),
        item("wang2025", { suppressAuthor: true }),
      ]),
    ).toBe("[@doe2024; -@wang2025]");
  });

  it.each(["12-14", "12, 15"])("leaves page %s bare for the style", (value) => {
    expect(
      formatPandocCitation([
        item("doe2024", { locator: { label: "p.", value } }),
      ]),
    ).toBe(`[@doe2024, ${value}]`);
  });

  it.each(["iv", "§5"])(
    "keeps the label of page %s, which Pandoc does not read as a page",
    (value) => {
      expect(
        formatPandocCitation([
          item("doe2024", { locator: { label: "p.", value } }),
        ]),
      ).toBe(`[@doe2024, {p. ${value}}]`);
    },
  );

  it("keeps a numeric suffix out of the page list", () => {
    expect(
      formatPandocCitation([
        item("doe2024", {
          locator: { label: "p.", value: "47" },
          suffix: ", 2nd par.",
        }),
      ]),
    ).toBe("[@doe2024, {p. 47}, 2nd par.]");
  });

  it("uses the braced key form when the simple form would lose punctuation", () => {
    expect(
      formatPandocCitation([
        item("XMPLITM3?"),
        item("doe,2024"),
        item("a{b}c"),
      ]),
    ).toBe("[@{XMPLITM3?}; @{doe,2024}; @{a{b}c}]");
  });

  it("omits null-keyed items and keeps the remaining order", () => {
    expect(
      formatPandocCitation([
        item("a"),
        item(null, { prefix: "ignored ", suffix: " ignored" }),
        item("b"),
      ]),
    ).toBe("[@a; @b]");
  });

  it("returns empty source when no keyed Citation Item remains", () => {
    expect(formatPandocCitation([])).toBe("");
    expect(formatPandocCitation([item(null)])).toBe("");
  });

  it.each(["", "Doe 2024", "line\nbreak"])(
    "rejects the unrepresentable citation key %j",
    (citationKey) => {
      expect(() => formatPandocCitation([item(citationKey)])).toThrow(
        expect.objectContaining({
          name: "PandocCitationError",
          code: "unrepresentable-value",
          itemIndex: 0,
          property: "citationKey",
        }),
      );
    },
  );

  it("prefers a standalone Author-in-text Citation", () => {
    expect(
      formatPandocCitation([item("doe2024")], "prefer-author-in-text"),
    ).toBe("@doe2024");
  });

  it("keeps a first-item Locator and Citation Suffix in trailing brackets", () => {
    expect(
      formatPandocCitation(
        [
          item("doe2024", {
            locator: { label: "p.", value: "3" },
            suffix: ", note 4",
          }),
        ],
        "prefer-author-in-text",
      ),
    ).toBe("@doe2024 [3, note 4]");
  });

  it("groups later Citation Items with the Author-in-text Citation", () => {
    expect(
      formatPandocCitation(
        [
          item("doe2024"),
          item("wang2025"),
          item("lee2026", { suppressAuthor: true }),
        ],
        "prefer-author-in-text",
      ),
    ).toBe("@doe2024 [@wang2025; -@lee2026]");
  });

  it("keeps first-item trailing properties before later Citation Items", () => {
    expect(
      formatPandocCitation(
        [
          item("doe2024", {
            locator: { label: "chap.", value: "iv" },
            suffix: ", overview",
          }),
          item("wang2025", { prefix: "compare " }),
        ],
        "prefer-author-in-text",
      ),
    ).toBe(
      "@doe2024 [{[chap.]{zotlit=chapter} iv}, overview; compare @wang2025]",
    );
  });

  it.each([
    ["Citation Prefix", { prefix: "see " }],
    ["Suppress Author", { suppressAuthor: true }],
  ] as const)("falls back to normal form for first-item %s", (_name, first) => {
    expect(
      formatPandocCitation(
        [item(null), item("doe2024", first), item("wang2025")],
        "prefer-author-in-text",
      ),
    ).toBe(
      "suppressAuthor" in first
        ? "[-@doe2024; @wang2025]"
        : "[see @doe2024; @wang2025]",
    );
  });

  it.each([
    ["prefix", "[see @other] ", null],
    ["suffix", null, "; @other"],
    ["suffix", null, "] @other"],
    ["prefix", "line\nbreak ", null],
  ] as const)(
    "rejects a %s that changes Citation structure",
    (property, prefix, suffix) => {
      expect(() =>
        formatPandocCitation([item("doe2024", { prefix, suffix })]),
      ).toThrow(
        expect.objectContaining({
          code: "unsafe-affix",
          itemIndex: 0,
          property,
        }),
      );
    },
  );

  it.each([
    ["locator.label", { label: "p. extra", value: "3" }],
    ["locator.label", { label: "", value: "3" }],
    ["locator.label", { label: "p.}", value: "3" }],
    ["locator.value", { label: "p.", value: "" }],
    ["locator.value", { label: "p.", value: "3}" }],
    ["locator.value", { label: "p.", value: "3-5; appendix" }],
    ["locator.value", { label: "p.", value: "3\n4" }],
  ] as const)("rejects an unsafe %s", (property, locator) => {
    expect(() => formatPandocCitation([item("doe2024", { locator })])).toThrow(
      expect.objectContaining({
        code: "unsafe-locator",
        itemIndex: 0,
        property,
      }),
    );
  });

  it.each([
    ["items", null],
    ["items", [{ citationKey: "doe2024" }]],
  ] as const)("rejects invalid %s input", (property, input) => {
    expect(() => {
      Reflect.apply(formatPandocCitation, undefined, [input]);
    }).toThrow(expect.objectContaining({ code: "invalid-input", property }));
  });

  it("rejects an unknown form", () => {
    expect(() =>
      formatPandocCitation([item("doe2024")], "author-in-text" as "normal"),
    ).toThrow(
      expect.objectContaining({ code: "invalid-input", property: "form" }),
    );
  });
});
