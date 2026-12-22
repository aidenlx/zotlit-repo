import { describe, expect, it } from "vitest";

import { referencesStyleOptions, STYLE_DEFAULT } from "./citation-style.ts";

const APA = { id: "http://www.zotero.org/styles/apa", title: "APA" };

describe("referencesStyleOptions", () => {
  it("keeps a selection Zotero no longer has", () => {
    const removed = "http://www.zotero.org/styles/removed";

    expect(
      referencesStyleOptions([APA], removed).map((option) => option.value),
    ).toEqual([STYLE_DEFAULT, APA.id, removed]);
  });
});
