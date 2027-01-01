import type { CitedWork } from "#services/citations/__fixtures__/citation-surface-mocks.ts";
import { expect, it } from "vitest";

import {
  openCitationVault,
  TIMEOUT,
} from "#services/citations/__fixtures__/citation-surfaces.ts";

const STYLE_ID = "http://www.zotero.org/styles/year-letters";
const STYLE = `<?xml version="1.0" encoding="utf-8"?>
<style xmlns="http://purl.org/net/xbiblio/csl" class="in-text" version="1.0">
  <info>
    <title>Year letters</title>
    <id>${STYLE_ID}</id>
    <updated>2020-01-01T00:00:00+00:00</updated>
  </info>
  <macro name="author-year">
    <group delimiter=" ">
      <names variable="author"><name form="short"/></names>
      <date variable="issued"><date-part name="year"/></date>
    </group>
  </macro>
  <citation disambiguate-add-year-suffix="true">
    <layout><text macro="author-year"/></layout>
  </citation>
  <bibliography>
    <sort><key variable="author"/><key variable="issued"/></sort>
    <layout>
      <text macro="author-year"/>
      <text variable="title" prefix=" "/>
    </layout>
  </bibliography>
</style>`;

const NOTE = "[@second]\n\n[@first]\n";

const FIRST: CitedWork = {
  work: {
    itemID: 1,
    key: "ABCD2345",
    citationKey: "first",
    title: "First article",
    creators: [["Jane", "Doe"]],
    date: "2020",
  },
  csl: {
    id: "first",
    type: "article-journal",
    title: "First article",
    author: [{ family: "Doe", given: "Jane" }],
    issued: { "date-parts": [[2020]] },
  },
};

const SECOND: CitedWork = {
  work: {
    ...FIRST.work,
    itemID: 2,
    key: "ZZZ99999",
    citationKey: "second",
    title: "Second article",
  },
  csl: { ...FIRST.csl, id: "second", title: "Second article" },
};

it(
  "keeps Pandoc’s year letters across citations and references when bibliography sort keys tie",
  { timeout: TIMEOUT },
  async () => {
    await using vault = await openCitationVault({
      styles: { "year-letters.csl": STYLE },
      settings: { "citation.references-style": STYLE_ID },
      works: { [FIRST.work.key]: FIRST, [SECOND.work.key]: SECOND },
      draftBody: NOTE,
      exportBody: NOTE,
    });

    const { html } = await vault.exportNote();
    const sidebar = await vault.sidebarText();
    const copied = await vault.copiedBibliography();
    for (const [key, year, title] of [
      ["second", "2020a", "Second article"],
      ["first", "2020b", "First article"],
    ] as const) {
      const citation = html
        ?.split(`data-cites="${key}">`)[1]
        ?.split("</span>")[0];
      expect(citation).toBe(`Doe ${year}`);
      const entry = `${citation} ${title}`;
      expect(html).toContain(entry);
      expect.soft(await vault.citationText(key), "citation").toBe(citation);
      expect.soft(await vault.popoverText(key), "popover").toContain(entry);
      expect.soft(sidebar, "sidebar").toContain(entry);
      expect.soft(copied, "copied bibliography").toContain(entry);
    }
  },
);

it(
  "renders only citations until a popover needs the list with the sidebar closed",
  { timeout: TIMEOUT },
  async () => {
    const entries: number[] = [];
    await using vault = await openCitationVault({
      styles: { "year-letters.csl": STYLE },
      settings: { "citation.references-style": STYLE_ID },
      works: { [FIRST.work.key]: FIRST, [SECOND.work.key]: SECOND },
      draftBody: NOTE,
      sidebarOpen: false,
      onCitationEntries: (count) => entries.push(count),
    });

    expect(await vault.citationText("second")).toBe("Doe 2020a");
    expect(entries).toEqual([0]);
    expect(await vault.popoverText("second")).toContain(
      "Doe 2020a Second article",
    );
    expect(entries).toEqual([0, 2]);
  },
);

const PAGE = "[@second, p. 1]\n\n[@first]\n";
const EDITED = "[@second, p. 12]\n\n[@first]\n";

it.each([
  { edit: "page", body: EDITED, mode: 0, year: "2020b" },
  {
    edit: "move",
    body: "[@first]\n\n[@second, p. 1]\n",
    mode: 1,
    year: "2020a",
  },
])(
  "renders a $edit edit once in mode $mode and publishes matching year letters",
  { timeout: TIMEOUT },
  async ({ body, mode, year }) => {
    const modes: number[] = [];
    await using vault = await openCitationVault({
      styles: { "year-letters.csl": STYLE },
      settings: { "citation.references-style": STYLE_ID },
      works: { [FIRST.work.key]: FIRST, [SECOND.work.key]: SECOND },
      draftBody: PAGE,
      onMode: (value) => modes.push(value),
    });
    await vault.sidebarText();
    await vault.citationText("first");
    modes.length = 0;
    await vault.editDraft(body);
    const snapshot = await vault.snapshot("[@first]");
    expect.soft(snapshot.citation).toBe(`Doe ${year}`);
    expect.soft(snapshot.entries).toContain(`Doe ${year} First article`);
    await vault.sidebarText();
    await vault.citationText("first");
    expect(modes).toEqual([mode]);
  },
);

it(
  "reuses note serials after a page edit with the list closed",
  { timeout: TIMEOUT },
  async () => {
    const modes: number[] = [];
    await using vault = await openCitationVault({
      styles: {
        "year-letters.csl": STYLE.replace('class="in-text"', 'class="note"'),
      },
      settings: { "citation.references-style": STYLE_ID },
      works: { [FIRST.work.key]: FIRST, [SECOND.work.key]: SECOND },
      draftBody: PAGE,
      sidebarOpen: false,
      onMode: (value) => modes.push(value),
    });
    await vault.citationText("first");
    await vault.editDraft(EDITED);
    await vault.citationText("first");
    expect(modes).toEqual([2, 0]);
  },
);
