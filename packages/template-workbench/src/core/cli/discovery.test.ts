import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { discoverTemplateData } from "./discovery.ts";

const DATA = { title: "Paper", creators: [{ family: "Smith" }] };

it("finds a field by a query with accents, and ranks the field of that name first", () => {
  const result = discoverTemplateData(DATA, "note", { query: "TÍTLE" });
  expect(result).toHaveProperty("matches.0.path", "zt.title");
});

describe("template-data path discovery", () => {
  const probe = vi.fn(() => "title");
  beforeEach(() => {
    vi.stubGlobal("discoveryProbe", probe);
  });
  afterEach(() => {
    expect(
      probe,
      "discovery ran code from the requested path",
    ).not.toHaveBeenCalled();
  });

  it.each([
    "zt[discoveryProbe()]",
    "zt['title' + discoveryProbe()]",
    "zt.creators[discoveryProbe() && 0]",
    "zt[(globalThis.discoveryProbe(), 'title')]",
    "zt.title.constructor.constructor('discoveryProbe()')()",
  ])("refuses %s without running it", (path) => {
    const result = discoverTemplateData(DATA, "note", { path });
    expect("error" in result ? result.error : JSON.stringify(result)).toContain(
      `Path '${path}' is not a field`,
    );
  });

  it.each([
    ["zt.title", "Paper"],
    ['zt["title"]', "Paper"],
    ["zt.creators[0].family", "Smith"],
  ])("reads the value at %s", (path, value) => {
    expect(discoverTemplateData(DATA, "note", { path })).toMatchObject({
      matches: [{ value }],
    });
  });
});
