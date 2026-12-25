import { describe, expect, it } from "vitest";

import {
  pandocCliFilter,
  pandocDefaults,
  pandocSandboxFilter,
  PANDOC_FILTER_FILENAME,
  PANDOC_RESOLVE_MAP_FILENAME,
} from "./index.ts";

import { FILTER_SOURCE } from "#core/pandoc/filter/__fixtures__.ts";

describe("bundled Pandoc integration files", () => {
  it("gives each filter variant only its own resolution path", () => {
    const cli = pandocCliFilter(FILTER_SOURCE);
    const sandbox = pandocSandboxFilter(FILTER_SOURCE);
    expect(cli).toContain('pandoc.pipe("obsidian"');
    expect(cli).not.toContain(PANDOC_RESOLVE_MAP_FILENAME);

    expect(sandbox).toContain(PANDOC_RESOLVE_MAP_FILENAME);
    expect(sandbox).not.toContain("pandoc.pipe");
  });

  it("resolves an installed CSL style from the CLI variant alone", () => {
    const cli = pandocCliFilter(FILTER_SOURCE);
    const sandbox = pandocSandboxFilter(FILTER_SOURCE);
    expect(cli).toContain('"zotlit:csl"');
    expect(cli).toContain('meta["zotlit-csl"]');

    expect(sandbox).not.toContain('"zotlit:csl"');
    expect(sandbox).not.toContain('meta["zotlit-csl"]');
  });

  it("locates the filter by co-location, ahead of citeproc", () => {
    expect(pandocDefaults).toContain(`\${.}/${PANDOC_FILTER_FILENAME}`);
    expect(pandocDefaults.indexOf(PANDOC_FILTER_FILENAME)).toBeLessThan(
      pandocDefaults.indexOf("citeproc"),
    );
  });
});
