import type { CitedWork } from "#services/citations/__fixtures__/citation-surface-mocks.ts";
import { expect, it } from "vitest";

import { inlineText } from "@zotlit/citations/obsidian/pandoc/inline-content.tsx";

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

function openNote(body: string) {
  return openCitationVault({
    styles: { "year-letters.csl": STYLE },
    settings: {
      "citation.references-style": STYLE_ID,
      "citation.wikilink-citations": true,
    },
    works: { [FIRST.work.key]: FIRST, [SECOND.work.key]: SECOND },
    draftBody: body,
    exportBody: body,
  });
}

it.each([
  [
    "a late referenced definition",
    "A long paragraph before the footnote.[^n]\n\n[^n]: See [[Doe 2024]].",
  ],
  ["an unused definition", "Then [@second].\n\n[^n]: See [[Doe 2024]]."],
])("matches export for %s", { timeout: TIMEOUT }, async (_, body) => {
  await using vault = await openNote(body);
  const { html } = await vault.exportNote();
  const doc = await vault.documentCitations();
  const exported = html
    ?.replaceAll(/\s+/g, " ")
    .split(/data-cites="[^"]+">/)
    .slice(1)
    .map((part) => part.split("</span>")[0]);
  expect(exported).toEqual(["Doe 2020"]);
  expect(
    [...doc!.formatted.values()]
      .flat()
      .map(({ text }) => inlineText(text.content)),
  ).toEqual(exported);
});
