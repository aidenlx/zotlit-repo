import { describe, expect, it } from "vitest";

import { itemWebUrl } from "@zotlit/db";

import { buildTemplateDataExport } from "./export.ts";

import { parseJsonObject } from "#__fixtures__/json-object.ts";
import { matching } from "#__fixtures__/matching.ts";

interface ExportedData {
  request: { key: string; root: string };
  zt: Record<string, unknown>;
}

const BASE = {
  indexedKey: "ABCD2345",
  pluginVersion: "2.1.0-beta.3",
  timestamp: "20260512-143000",
} as const;

describe("buildTemplateDataExport", () => {
  it("names the file after the exported key and the timestamp", () => {
    const { filename } = buildTemplateDataExport({
      ...BASE,
      root: {},
      contractRoot: "note",
    });
    expect(filename).toBe("zotlit-template-data-ABCD2345-20260512-143000.json");
  });

  it("carries the group suffix of a group-library key into the file name", () => {
    const { filename } = buildTemplateDataExport({
      ...BASE,
      indexedKey: "ABCD2345g12345",
      root: {},
      contractRoot: "note",
    });
    expect(filename).toBe(
      "zotlit-template-data-ABCD2345g12345-20260512-143000.json",
    );
  });

  it("heads the file with the zt-contract version, the plugin version, and the request", () => {
    const { json } = buildTemplateDataExport({
      ...BASE,
      root: { title: "On the Origin of Species" },
      contractRoot: "note",
    });
    expect(parseJsonObject<ExportedData>(json)).toEqual({
      templateContractVersion: matching(expect.any(Number)),
      pluginVersion: "2.1.0-beta.3",
      request: { key: "ABCD2345", root: "note" },
      zt: { title: "On the Origin of Species" },
    });
  });

  it("echoes the annotation root when the pane is anchored at an annotation", () => {
    const { json } = buildTemplateDataExport({
      ...BASE,
      indexedKey: "WXYZ6789",
      root: { text: "natural selection" },
      contractRoot: "annotation",
    });
    expect(parseJsonObject<ExportedData>(json).request).toEqual({
      key: "WXYZ6789",
      root: "annotation",
    });
  });

  it("serializes the root through the contract, keeping nested data", () => {
    const { json } = buildTemplateDataExport({
      ...BASE,
      root: { tags: ["evolution", "biology"], citekey: "darwin1859origin" },
      contractRoot: "note",
    });
    expect(parseJsonObject<ExportedData>(json).zt).toEqual({
      tags: ["evolution", "biology"],
      citekey: "darwin1859origin",
    });
  });

  it("writes no Zotero account name into a personal-library weblink", () => {
    const personal = (key: string) => itemWebUrl(key, null, "Jane Researcher");
    const placeholder = (key: string) =>
      `https://www.zotero.org/username/items/${key}`;
    const { json } = buildTemplateDataExport({
      ...BASE,
      root: {
        weblink: personal("ABCD2345"),
        annotations: [
          { key: "ANNO2345", parentItem: { weblink: personal("ABCD2345") } },
        ],
        notes: [{ key: "NOTE2345", title: "Methods" }],
        relatedItems: [
          { weblink: personal("REL22345") },
          { weblink: itemWebUrl("GRP22345", 99, "Jane Researcher") },
        ],
      },
      contractRoot: "note",
    });
    expect(json).not.toMatch(/jane.researcher/i);
    expect(parseJsonObject<ExportedData>(json).zt).toEqual({
      weblink: placeholder("ABCD2345"),
      annotations: [
        { key: "ANNO2345", parentItem: { weblink: placeholder("ABCD2345") } },
      ],
      notes: [{ key: "NOTE2345", title: "Methods" }],
      relatedItems: [
        { weblink: placeholder("REL22345") },
        { weblink: "https://www.zotero.org/groups/99/items/GRP22345" },
      ],
    });
  });

  it("indents the file so a reader can scan it", () => {
    const { json } = buildTemplateDataExport({
      ...BASE,
      root: {},
      contractRoot: "note",
    });
    expect(json).toContain('\n  "pluginVersion"');
  });
});
