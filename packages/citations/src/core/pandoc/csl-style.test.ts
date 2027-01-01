import { describe, expect, it } from "vitest";

import { isStandaloneCslStyle, styleFileOf } from "./csl-style.ts";

import { xmlElement } from "#__fixtures__/pandoc/csl-xml.ts";

describe("styleFileOf", () => {
  it.each([
    {
      name: "a double-quoted href with an apostrophe",
      href: `"https://example.org/styles/author's-style"`,
      parentId: "https://example.org/styles/author's-style",
    },
    {
      name: "a single-quoted href with a double quote",
      href: `'https://example.org/styles/author"s-style'`,
      parentId: 'https://example.org/styles/author"s-style',
    },
    {
      name: "an href without either quote in the value",
      href: '"https://example.org/styles/author-style"',
      parentId: "https://example.org/styles/author-style",
    },
  ])("reads the whole parent ID from $name", ({ href, parentId }) => {
    const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">
      <info>
        <title>Dependent Style</title>
        <id>https://example.org/styles/dependent</id>
        <link href=${href} rel="independent-parent"/>
      </info>
    </style>`;

    expect(styleFileOf("dependent.csl", xml)?.parentId).toBe(parentId);
  });

  it.each([
    { name: "no title", title: "" },
    { name: "an empty title", title: "<title>  </title>" },
  ])("titles a style with $name by its ID, not its file name", ({ title }) => {
    const xml = `<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0">
      <info>
        ${title}
        <id>http://www.zotero.org/styles/lab-house-style</id>
      </info>
    </style>`;

    expect(
      styleFileOf("/Users/researcher/Zotero/styles/private-draft.csl", xml)
        ?.title,
    ).toBe("http://www.zotero.org/styles/lab-house-style");
  });
});

describe("isStandaloneCslStyle", () => {
  const layout = xmlElement("layout");
  const citation = xmlElement("citation", layout);

  it.each([
    ["text that is no XML", null, false],
    ["another root element", xmlElement("info", citation), false],
    ["no rendering element", xmlElement("style", xmlElement("info")), false],
    [
      "a bibliography without a layout beside a citation with one",
      xmlElement(
        "style",
        citation,
        xmlElement("bibliography", xmlElement("sort")),
      ),
      false,
    ],
    [
      "a citation and a bibliography that each have a layout",
      xmlElement("style", citation, xmlElement("bibliography", layout)),
      true,
    ],
  ])("reads %s", (_, root, standalone) => {
    expect(isStandaloneCslStyle(root)).toBe(standalone);
  });
});
