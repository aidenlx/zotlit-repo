import { expect, it, describe } from "vitest";

import { firstCitationKey } from "@zotlit/templates/pandoc-citation";

import { scanNote } from "./scan-note.ts";
const readGroups = (text: string) => scanNote(text).citations;
it.each(["@a", "@a/b", "@{abc?}", "@王2020", "@abc:123"])(
  "reads the same suggestion key as the worker for %s",
  (key) => {
    expect(firstCitationKey(`${key}, `)?.citationKey).toBe(
      readGroups(key)[0]?.items[0]?.citationKey,
    );
  },
);
describe("readGroups", () => {
  it("scans one normal Citation through the public Interface", () => {
    expect(readGroups("See [@doe2024].")).toMatchObject([
      {
        start: 4,
        end: 14,
        mode: "normal",
        items: [
          {
            start: 5,
            end: 13,
            citationKey: "doe2024",
            mode: "normal",
            suppressAuthor: false,
            prefix: null,
            suffix: null,
            locator: null,
          },
        ],
      },
    ]);
  });

  it("retains normal Citation Item properties and key spans", () => {
    const source = "[see @doe2024, {p. 3}, note 4; compare -@wang2025]";
    const [citation] = readGroups(source);

    expect(citation).toMatchObject({
      start: 0,
      end: source.length,
      mode: "normal",
      items: [
        {
          citationKey: "doe2024",
          mode: "normal",
          suppressAuthor: false,
          prefix: "see ",
          suffix: ", note 4",
          locator: { label: "page", value: "3" },
        },
        {
          citationKey: "wang2025",
          mode: "suppress-author",
          suppressAuthor: true,
          prefix: "compare ",
          suffix: null,
          locator: null,
        },
      ],
    });
    expect(
      citation!.items.map(({ start, end }) => source.slice(start, end)),
    ).toEqual(["@doe2024", "-@wang2025"]);
  });

  it("groups an Author-in-text Citation with its trailing items", () => {
    const source =
      "Before @doe2024 [{chap. iv}, overview; compare @wang2025; -@lee2026] after";
    const [citation] = readGroups(source);

    expect(source.slice(citation!.start, citation!.end)).toBe(
      "@doe2024 [{chap. iv}, overview; compare @wang2025; -@lee2026]",
    );
    expect(citation).toMatchObject({
      mode: "author-in-text",
      items: [
        {
          citationKey: "doe2024",
          mode: "author-in-text",
          prefix: null,
          suffix: ", overview",
          locator: { label: "chapter", value: "iv" },
        },
        {
          citationKey: "wang2025",
          mode: "normal",
          prefix: "compare ",
        },
        {
          citationKey: "lee2026",
          mode: "suppress-author",
          suppressAuthor: true,
        },
      ],
    });
  });

  it("recognizes standalone Author-in-text and Suppress Author Citations", () => {
    expect(
      readGroups("@doe2024 and -@wang2025").map((citation) => ({
        mode: citation.mode,
        itemMode: citation.items[0]!.mode,
        citationKey: citation.items[0]!.citationKey,
      })),
    ).toEqual([
      {
        mode: "author-in-text",
        itemMode: "author-in-text",
        citationKey: "doe2024",
      },
      {
        mode: "suppress-author",
        itemMode: "suppress-author",
        citationKey: "wang2025",
      },
    ]);
  });

  it("uses half-open UTF-16 offsets before and inside a Citation", () => {
    const source = "😀 [@{文献?}]";
    const [citation] = readGroups(source);
    const [citationItem] = citation!.items;

    expect(citation).toMatchObject({ start: 3, end: 11 });
    expect(citationItem).toMatchObject({ start: 4, end: 10 });
    expect(source.slice(citation!.start, citation!.end)).toBe("[@{文献?}]");
    expect(source.slice(citationItem!.start, citationItem!.end)).toBe(
      "@{文献?}",
    );
  });

  it("finds Citations in source order and leaves ordinary text alone", () => {
    expect(
      readGroups(
        "mail a@b.com; [an aside]; malformed [@a; prose]; `[@code]`; [@ok] then @text",
      ).map(({ mode, items }) => [mode, items.map((item) => item.citationKey)]),
    ).toEqual([
      ["author-in-text", ["a"]],
      ["normal", ["ok"]],
      ["author-in-text", ["text"]],
    ]);
  });

  it("reads textual keys in labels and spans and excludes footnote markers", () => {
    expect(
      readGroups(
        "[@link](https://example.com) [@ref][id] [@span]{.class} [^@foot] @ok",
      ).map((citation) => citation.items.map((item) => item.citationKey)),
    ).toEqual([["link"], ["ref"], ["span"], ["ok"]]);
  });
});

it("retains Pandoc note numbers and nested citation text in the module request", () => {
  const groups = readGroups("[see [@inner] @outer, pp. 2–4] and @next");
  expect(groups.map((x) => x.pandoc[0]?.citationNoteNum)).toEqual([2, 2, 3]);
  expect(groups[0]?.pandoc[0]).toMatchObject({
    citationPrefix: [
      { t: "Str", c: "see" },
      { t: "Space" },
      { t: "Cite", c: [groups[1]!.pandoc, [{ t: "Str", c: "[@inner]" }]] },
    ],
    citationSuffix: [
      { t: "Str", c: "," },
      { t: "Space" },
      { t: "Str", c: "pp.\u00a02–4" },
    ],
  });
});
