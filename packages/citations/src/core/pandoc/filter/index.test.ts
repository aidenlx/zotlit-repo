import { describe, expect, it } from "vitest";

import { RESOLVE_MAP_FILE } from "@zotlit/pandoc-pack/worker/protocol.ts";

import { pandocDefaults, PANDOC_FILTER_FILENAME } from "./index.ts";

import {
  CLI_FILTER,
  SANDBOX_FILTER,
} from "#core/pandoc/filter/__fixtures__/filter.ts";

describe("bundled Pandoc integration files", () => {
  it("gives each filter variant only its own resolution path", () => {
    expect(CLI_FILTER).toContain('pandoc.pipe("obsidian"');
    expect(CLI_FILTER).not.toContain(RESOLVE_MAP_FILE);

    expect(SANDBOX_FILTER).toContain(RESOLVE_MAP_FILE);
    expect(SANDBOX_FILTER).not.toContain("pandoc.pipe");
  });

  it("resolves an installed CSL style from the CLI variant alone", () => {
    expect(CLI_FILTER).toContain('"zotlit:csl"');
    expect(CLI_FILTER).toContain('meta["zotlit-csl"]');

    expect(SANDBOX_FILTER).not.toContain('"zotlit:csl"');
    expect(SANDBOX_FILTER).not.toContain('meta["zotlit-csl"]');
  });

  it("locates the filter by co-location, ahead of citeproc", () => {
    expect(pandocDefaults).toContain(`\${.}/${PANDOC_FILTER_FILENAME}`);
    expect(pandocDefaults.indexOf(PANDOC_FILTER_FILENAME)).toBeLessThan(
      pandocDefaults.indexOf("citeproc"),
    );
  });
});
