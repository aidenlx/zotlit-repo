import { describe, expect, it } from "vitest";

import { explorerSections, sentenceCase } from "./explorer-sections.ts";
import type { TemplateRoot } from "./model.ts";

import { buildDisplayTree } from "#core/data-tree/index.ts";

const nodesOf = (data: Record<string, unknown>) =>
  buildDisplayTree(data, { expanded: new Set() });
const reader = (root: TemplateRoot, locale = "en") => ({
  root,
  locale,
});

describe("explorerSections", () => {
  it("leads with the common fields and gives every other field one home", () => {
    const sections = explorerSections(
      nodesOf({
        DOI: "10.1/x",
        title: "A paper",
        dateAdded: "2025-02-13",
        tags: [],
        volume: "2",
        weblink: null,
      }),
      reader("note"),
    );
    expect(
      sections.map((section) => [
        section.id,
        section.rows.map((row) => row.node.key),
      ]),
    ).toEqual([
      ["common", ["title", "tags"]],
      ["reference", ["volume"]],
      ["identifiers", ["DOI"]],
      ["links", ["weblink"]],
      ["record", ["dateAdded"]],
    ]);
  });

  it("places a field the taxonomy does not name in the first section, after the named ones", () => {
    const sections = explorerSections(
      nodesOf({ numPages: "12", volume: "2", title: "A paper" }),
      reader("note"),
    );
    expect(sections[1]?.rows.map((row) => row.node.key)).toEqual([
      "volume",
      "numPages",
    ]);
    expect(sections[1]?.rows[1]?.label).toBe("# of pages");
  });

  it("shows each alias pair once, under the common name", () => {
    const sections = explorerSections(
      nodesOf({
        abstract: "Text",
        abstractNote: "Text",
        publicationTitle: "PLoS Medicine",
        containerTitle: "PLoS Medicine",
      }),
      reader("note"),
    );
    expect(
      sections.flatMap((section) => section.rows.map((row) => row.node.key)),
    ).toEqual(["abstract", "publicationTitle"]);
  });

  it("hides the note-name stubs that are empty for every item", () => {
    const sections = explorerSections(
      nodesOf({ title: "A paper", notePath: "", noteLink: () => "" }),
      reader("filename"),
    );
    expect(
      sections.flatMap((section) => section.rows.map((row) => row.node.key)),
    ).toEqual(["title"]);
  });
});

describe("sentenceCase", () => {
  it("lowers later words and keeps initialisms", () => {
    expect(sentenceCase("Date Added")).toBe("Date added");
    expect(sentenceCase("Library Catalog")).toBe("Library catalog");
    expect(sentenceCase("DOI")).toBe("DOI");
    expect(sentenceCase("URL")).toBe("URL");
    expect(sentenceCase("# of Pages")).toBe("# of pages");
    expect(sentenceCase("Date Last  Modified")).toBe("Date last  modified");
    expect(sentenceCase("Loc. In Archive")).toBe("Loc. in archive");
  });
});
