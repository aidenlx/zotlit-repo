import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  citationExampleLabel,
  citationVariantLabel,
} from "./citation-preview.ts";

describe("Citation preview labels", () => {
  it.each([
    ["one-item", m.workbench_citation_example_one_item()],
    ["two-items", m.workbench_citation_example_two_items()],
    ["item-with-page", m.workbench_citation_example_item_with_page()],
    ["suppressed-author", m.workbench_citation_example_suppressed_author()],
    ["prefix-and-suffix", m.workbench_citation_example_prefix_and_suffix()],
    ["annotation-citation", m.workbench_citation_example_annotation_citation()],
  ] as const)("names the %s example", (id, label) => {
    expect(citationExampleLabel(id)).toBe(label);
  });

  it.each([
    ["main", m.workbench_citation_variant_main()],
    ["alt", m.workbench_citation_variant_alt()],
  ] as const)("names the %s variant", (variant, label) => {
    expect(citationVariantLabel(variant)).toBe(label);
  });
});
