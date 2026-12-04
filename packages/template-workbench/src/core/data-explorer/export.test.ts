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

const PLATFORMS = [
  {
    name: "POSIX",
    stored: "/Users/jdoe/Zotero/storage/STOR2345/paper.pdf",
    storedMasked: "/Users/username/Zotero/storage/STOR2345/paper.pdf",
    linked:
      "/home/jdoe/CloudStorage/GoogleDrive-jane.doe@example.org/paper.pdf",
    linkedMasked: "/home/username/CloudStorage/email/paper.pdf",
    url: "file:///Users/jdoe/Library/CloudStorage/GoogleDrive-jane.doe%40example.org/My%20Drive/paper.pdf",
    urlMasked:
      "file:///Users/username/Library/CloudStorage/email/My%20Drive/paper.pdf",
  },
  {
    name: "Windows",
    stored: "C:\\Users\\jdoe\\Zotero\\storage\\STOR2345\\paper.pdf",
    storedMasked: "C:\\Users\\username\\Zotero\\storage\\STOR2345\\paper.pdf",
    linked: "G:\\GoogleDrive-jane.doe@example.org\\paper.pdf",
    linkedMasked: "G:\\email\\paper.pdf",
    url: "file:///C:/Users/jdoe/Zotero/cache/library/IMG22345.png",
    urlMasked: "file:///C:/Users/username/Zotero/cache/library/IMG22345.png",
  },
] as const;

describe("buildTemplateDataExport on other path forms", () => {
  it.each([
    [
      "/Volumes/Backup/Users/jdoe/a.pdf",
      "/Volumes/Backup/Users/username/a.pdf",
    ],
    ["/mnt/c/Users/jdoe/a.pdf", "/mnt/c/Users/username/a.pdf"],
    ["/var/home/jdoe/a.pdf", "/var/home/username/a.pdf"],
    [
      "\\\\server\\share\\Users\\jdoe\\a.pdf",
      "\\\\server\\share\\Users\\username\\a.pdf",
    ],
    ["file:///Users/John%20Doe/a.pdf", "file:///Users/username/a.pdf"],
    ["/srv/papers/jane.doe@example.org.pdf", "/srv/papers/email.pdf"],
    ["/srv/papers/josé@example.org/a.pdf", "/srv/papers/email/a.pdf"],
    ["/srv/papers/figure@2x.png", "/srv/papers/figure@2x.png"],
    ["/srv/papers/Smith@2020.pdf", "/srv/papers/Smith@2020.pdf"],
  ])("writes %s as %s", (filePath, masked) => {
    const { json } = buildTemplateDataExport({
      ...BASE,
      root: { attachments: [{ filePath }] },
      contractRoot: "note",
    });
    expect(parseJsonObject<ExportedData>(json).zt).toEqual({
      attachments: [{ filePath: masked }],
    });
  });
});

describe.each(PLATFORMS)(
  "buildTemplateDataExport on $name paths",
  ({ stored, storedMasked, linked, linkedMasked, url, urlMasked }) => {
    const link = (target: string) => () => `[paper.pdf](${target})`;
    const attachment = (filePath: string) => ({
      filePath,
      fileLink: link(url),
    });
    const annotation = {
      authorName: "Sam Colleague",
      imgLink: link(url),
      fileLink: link(url),
      parentAttachment: attachment(stored),
    };
    const roots = {
      note: {
        notePath: "literatures/paper.md",
        attachments: [attachment(stored), attachment(linked)],
        annotations: [annotation, { ...annotation, authorName: null }],
      },
      annotation,
    } as const;

    it.each(Object.keys(roots) as (keyof typeof roots)[])(
      "writes no OS user name, email or annotation author at the %s root",
      (root) => {
        const { json } = buildTemplateDataExport({
          ...BASE,
          root: roots[root],
          contractRoot: root,
        });
        expect(json).not.toMatch(/jdoe|jane\.doe|Sam Colleague/);
        expect(json).toContain(JSON.stringify(`[paper.pdf](${urlMasked})`));
      },
    );

    it("keeps the shape of each path and the null author", () => {
      const { json } = buildTemplateDataExport({
        ...BASE,
        root: roots.note,
        contractRoot: "note",
      });
      const { zt } = parseJsonObject<ExportedData>(json);
      expect(zt).toMatchObject({
        notePath: "literatures/paper.md",
        attachments: [{ filePath: storedMasked }, { filePath: linkedMasked }],
        annotations: [
          {
            authorName: "author",
            parentAttachment: { filePath: storedMasked },
          },
          { authorName: null },
        ],
      });
    });
  },
);
