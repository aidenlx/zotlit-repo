import { describe, expect, it } from "vitest";

import {
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";

import { TemplateFacade } from "./facade.ts";
import { grantJavaScriptTemplates } from "./javascript-consent.ts";

const citation = {
  item: { citationKey: "doe2024" },
  prefix: null,
  suffix: null,
  locator: null,
  labelShort: "p.",
  suppressAuthor: false,
};

function render(
  language: "liquid" | "eta",
  source: string,
  citations: unknown = [citation],
): string {
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  facade.define("cite", source, language);
  return facade.render("cite", { citations });
}

function errorOf(rendering: () => string): Error {
  try {
    rendering();
  } catch (error) {
    return error as Error;
  }
  throw new Error("Expected rendering to fail");
}

function domainErrorOf(
  language: "liquid" | "eta",
  rendering: () => string,
): unknown {
  const error = errorOf(rendering);
  return language === "liquid" ? error.message : error.cause;
}

describe("pandoc_cite Liquid filter", () => {
  it("formats the Citation Item array", () => {
    expect(render("liquid", "{{ zt.citations | pandoc_cite }}")).toBe(
      "[@doe2024]",
    );
  });

  it("accepts prefer-author-in-text", () => {
    expect(
      render(
        "liquid",
        '{{ zt.citations | pandoc_cite: "prefer-author-in-text" }}',
      ),
    ).toBe("@doe2024");
  });
});

describe("pandocCite Eta helper", () => {
  it("matches the Liquid filter", () => {
    expect(render("eta", "<%= pandocCite(zt.citations) %>")).toBe("[@doe2024]");
    expect(
      render("eta", '<%= pandocCite(zt.citations, "prefer-author-in-text") %>'),
    ).toBe("@doe2024");
  });
});

describe.each([
  {
    name: "Liquid",
    language: "liquid",
    invalidSource: '{{ zt.citations | pandoc_cite: "unknown" }}',
    validSource: "{{ zt.citations | pandoc_cite }}",
    unknownForm: stringContaining("Unknown Pandoc Citation form"),
    invalidShape: stringContaining("requires a Citation Item array"),
    unrepresentable: stringContaining("citation key Pandoc cannot represent"),
  },
  {
    name: "Eta",
    language: "eta",
    invalidSource: '<%= pandocCite(zt.citations, "unknown") %>',
    validSource: "<%= pandocCite(zt.citations) %>",
    unknownForm: objectContaining({
      name: "PandocCitationError",
      code: "invalid-input",
      property: "form",
    }),
    invalidShape: objectContaining({
      name: "PandocCitationError",
      code: "invalid-input",
      property: "items",
    }),
    unrepresentable: objectContaining({
      name: "PandocCitationError",
      code: "unrepresentable-value",
      property: "citationKey",
    }),
  },
] as const)(
  "$name Pandoc Citation Adapter",
  ({
    language,
    invalidSource,
    validSource,
    unknownForm,
    invalidShape,
    unrepresentable,
  }) => {
    it("rejects an unknown form", () => {
      const error = domainErrorOf(language, () =>
        render(language, invalidSource),
      );
      expect(error).toEqual(unknownForm);
    });

    it("rejects an invalid input shape", () => {
      const error = domainErrorOf(language, () =>
        render(language, validSource, {}),
      );
      expect(error).toEqual(invalidShape);
    });

    it("propagates domain errors", () => {
      const error = domainErrorOf(language, () =>
        render(language, validSource, [
          { ...citation, item: { citationKey: "Doe 2024" } },
        ]),
      );
      expect(error).toEqual(unrepresentable);
    });
  },
);
