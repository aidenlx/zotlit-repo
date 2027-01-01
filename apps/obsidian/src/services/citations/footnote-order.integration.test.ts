import type { CitedWork } from "#services/citations/__fixtures__/citation-surface-mocks.ts";
import { expect, it } from "vitest";

import {
  inlineText,
  noteContent,
} from "@zotlit/citations/obsidian/pandoc/inline-content.tsx";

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

function openNote(body: string, style: string) {
  return openCitationVault({
    styles: { "year-letters.csl": style },
    settings: { "citation.references-style": STYLE_ID },
    works: { [FIRST.work.key]: FIRST, [SECOND.work.key]: SECOND },
    draftBody: body,
    exportBody: body,
  });
}

it(
  "assigns tied year letters at the footnote reference as in export",
  { timeout: TIMEOUT },
  async () => {
    await using vault = await openNote(
      "One.[^n] Then [@first]. Again [@second].\n\n[^n]: See [@second].",
      STYLE,
    );
    const { html } = await vault.exportNote();
    const doc = await vault.documentCitations();
    for (const [key, year] of [
      ["second", "2020a"],
      ["first", "2020b"],
    ] as const) {
      const citation = html
        ?.split(`data-cites="${key}">`)[1]
        ?.split("</span>")[0];
      expect(citation).toBe(`Doe ${year}`);
      expect(
        doc?.formatted
          .get(`[@${key}]`)
          ?.map(({ text }) => inlineText(text.content)),
      ).toEqual(key === "second" ? [citation, citation] : [citation]);
    }
  },
);

const NUMBERED = `<style xmlns="http://purl.org/net/xbiblio/csl" class="note" version="1.0">
  <info><title>Numbers</title><id>${STYLE_ID}</id><updated>2020-01-01T00:00:00+00:00</updated></info>
  <citation><layout><choose><if position="ibid"><text value="ibid"/></if>
    <else><text variable="citation-number"/></else></choose></layout></citation>
  <bibliography><layout><text variable="citation-number"/><text variable="title" prefix=" "/></layout></bibliography>
</style>`;

it(
  "numbers citations and resolves ibid inside and after a footnote",
  { timeout: TIMEOUT },
  async () => {
    const body =
      "One.[^n] Then [@first]. Again [@first].\n\n[^n]: See [@second]. Also [@second].";
    await using vault = await openNote(body, NUMBERED);
    const { html } = await vault.exportNote();
    const doc = await vault.documentCitations();
    const sidebar = await vault.sidebarText();
    expect(sidebar).toContain("1 Second article");
    expect(sidebar).toContain("2 First article");
    const values = [...doc!.formatted.values()]
      .flat()
      .sort((a, b) => a.start - b.start)
      .map(({ start, text, serials }) => [
        start,
        inlineText(noteContent(text.content)),
        serials,
      ]);
    expect(html).toContain('data-cites="second">(1)</span>');
    expect(html).toContain('data-cites="second">(ibid)</span>');
    expect(html).toContain('<li id="fn2"><p>2<a');
    expect(html).toContain('<li id="fn3"><p>Ibid<a');
    expect(values).toEqual([
      [body.indexOf("[@first]"), "2", [2]],
      [body.lastIndexOf("[@first]"), "Ibid", [2]],
      [body.indexOf("[@second]"), "1", [1]],
      [body.lastIndexOf("[@second]"), "Ibid", [1]],
    ]);
  },
);
