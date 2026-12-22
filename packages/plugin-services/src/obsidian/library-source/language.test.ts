import { describe, expect, it } from "vitest";

import { effectiveZoteroLanguage } from "./language.ts";

describe("the Zotero language", () => {
  it.each([
    ["en-GB", "en-GB"],
    ["de-AT", "de"],
    ["tlh-KL", "en-US"],
  ])(
    "gives Zotero's language for the system language %s when Automatic",
    (system, zotero) => {
      expect(effectiveZoteroLanguage("auto", system)).toBe(zotero);
    },
  );

  it("gives the chosen language over the system language", () => {
    expect(effectiveZoteroLanguage("fr-FR", "en-GB")).toBe("fr-FR");
  });
});
