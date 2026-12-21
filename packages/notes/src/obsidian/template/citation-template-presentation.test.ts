import { expect, it } from "vitest";

import type { CitationTemplateStatus } from "./service.ts";
import { citationTemplatePresentation } from "./settings-rows.ts";

const DEFAULT_STATUS: CitationTemplateStatus = {
  path: "Templates/zotlit-citation.md",
  customized: false,
  language: "liquid",
  inertPath: null,
  compileError: null,
};

it("offers Open for the built-in template", () => {
  expect(citationTemplatePresentation(DEFAULT_STATUS)).toMatchObject({
    source: { kind: "built-in" },

    reset: undefined,
  });
});
it("names the vault document and offers Open and Reset", () => {
  expect(
    citationTemplatePresentation({ ...DEFAULT_STATUS, customized: true }),
  ).toMatchObject({
    source: { kind: "document", text: DEFAULT_STATUS.path },
  });
});
it("shows an inert-template warning and the compiler diagnostic when present", () => {
  expect(citationTemplatePresentation(DEFAULT_STATUS)).toMatchObject({
    inertWarning: undefined,
    compileError: null,
  });
  const path = DEFAULT_STATUS.path;
  expect(
    citationTemplatePresentation({
      ...DEFAULT_STATUS,
      customized: true,
      language: "eta",
      inertPath: path,
    }).inertWarning,
  ).toBeDefined();
  expect(
    citationTemplatePresentation({
      ...DEFAULT_STATUS,
      customized: true,
      compileError: "Unexpected token",
    }).compileError,
  ).toBe("Unexpected token");
});
