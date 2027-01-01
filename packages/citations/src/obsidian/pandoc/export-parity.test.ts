import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { CslItemData } from "@zotlit/db";
import {
  citationOfRun,
  wikilinkCitation,
} from "@zotlit/plugin-kernel/wikilink-citation.ts";

import { makeInProcessCitationEngine } from "#__fixtures__/citation-engine.ts";
import { readOracle } from "#__fixtures__/oracle/cases.ts";
import { openExportEngine } from "#__fixtures__/pandoc/export-engine.ts";
import { exportedText } from "#__fixtures__/pandoc/exported-text.ts";
import { withDefaultLocale } from "#core/pandoc/csl-style.ts";
import { inlineText } from "#obsidian/pandoc/inline-content.tsx";
import { readWrittenCitation } from "#worker/citation-index/pandoc.ts";

const pinyin = ["an", "lin", "wang", "zhong", "hong"];
const english = ["hong", "zhong", "an", "lin", "wang"];
const stroke = ["zhong", "wang", "an", "lin", "hong"];

it.effect.each([
  { locale: "zh-yue-HK", order: pinyin },
  { locale: "zh-cmn-Hans-CN", order: pinyin },
  { locale: "zh-min-nan", order: pinyin },
  { locale: "x-zotlit", order: english },
  { locale: "abcd", order: english },
  { locale: "zh-HK", order: stroke },
])(
  "uses citeproc-js reference order in the note and HTML for $locale",
  Effect.fnUntraced(function* ({ locale, order }) {
    const authors = {
      wang: "王",
      zhong: "中",
      lin: "林",
      hong: "Hong",
      an: "安",
    };
    const items: CslItemData[] = Object.entries(authors).map(
      ([id, family], i) => ({
        id,
        type: "book",
        title: `Study ${i}`,
        author: [{ family }],
        issued: { "date-parts": [[2000 + i]] },
      }),
    );
    const source = "[@wang; @zhong; @lin; @hong; @an]";
    const note = yield* makeInProcessCitationEngine();
    const request = {
      items,
      locale,
      notePath: "Review.md",
      style: { kind: "default" } as const,
      citations: [readWrittenCitation(source)],
    };
    const session = yield* note.citations(request);
    const { entries, citations } = yield* note.citations({
      ...request,
      includeBibliography: true,
    });
    expect(session.citations).toEqual(citations);
    expect(entries.map(({ id }) => id)).toEqual(order);

    const engine = yield* Effect.acquireDisposable(
      Effect.promise(() => openExportEngine()),
    );
    const document = yield* Effect.promise(() =>
      engine.prepareDocument({
        markdown: `---\nlang: ${locale}\n---\n\n${source}`,
        resolveMap: { citations: {} },
      }),
    );
    const html = yield* Effect.promise(() =>
      engine.renderPrepared({ document, format: "html", bibliography: items }),
    );
    expect(exportedText(html).references).toEqual(
      entries.map(({ content }) => inlineText(content)),
    );
  }),
  60_000,
);

it.effect(
  "orders numbered titles and assigns year letters alike in the note and export",
  () =>
    Effect.gen(function* () {
      const items: CslItemData[] = ["10", "9"].map((title) => ({
        id: `work${title}`,
        type: "article-journal",
        title,
        author: [{ family: "Collator", given: "Lena" }],
        issued: { "date-parts": [[2010]] },
      }));
      const markdown = "[@work10; @work9]";
      const styleXml = readOracle().styles.apa!;
      const note = yield* makeInProcessCitationEngine();
      const { entries } = yield* note.citations({
        items,
        style: { kind: "xml", xml: styleXml },
        citations: [readWrittenCitation(markdown)],
        includeBibliography: true,
      });
      const engine = yield* Effect.acquireDisposable(
        Effect.promise(() => openExportEngine()),
      );
      const document = yield* Effect.promise(() =>
        engine.prepareDocument({ markdown, resolveMap: { citations: {} } }),
      );
      const html = yield* Effect.promise(() =>
        engine.renderPrepared({
          document,
          format: "html",
          bibliography: items,
          styleXml,
        }),
      );
      expect(entries.map(({ id }) => id)).toEqual(["work9", "work10"]);
      const references = entries.map(({ content }) => inlineText(content));
      expect(references[0]).toContain("2010a");
      expect(references[1]).toContain("2010b");
      expect(exportedText(html).references).toEqual(references);
    }),
  60_000,
);

it.effect(
  "localizes generated locators in the note and export, leaving a typed abbreviation intact",
  () =>
    Effect.gen(function* () {
      const items: CslItemData[] = [
        {
          id: "doe",
          type: "book",
          title: "Research",
          author: [{ family: "Doe", given: "Jane" }],
          issued: { "date-parts": [[2020]] },
        },
      ];
      const link = "Doe#cite:label=chapter&locator=3&suffix=2nd%20ed.";
      const citation = wikilinkCitation(link, {
        enabled: true,
        literatureNote: () => ({
          path: "Doe.md",
          indexedKey: "doe",
          citationKey: "doe",
        }),
      })!;
      const { source } = citationOfRun([{ citation, source: null }]);
      const typed = "[@doe, {chap. 3}]";
      const styleXml = withDefaultLocale(readOracle().styles.apa!, "de-DE");
      const note = yield* makeInProcessCitationEngine();
      const { citations } = yield* note.citations({
        items,
        style: { kind: "xml", xml: styleXml },
        citations: [source, typed].map(readWrittenCitation),
      });
      const engine = yield* Effect.acquireDisposable(
        Effect.promise(() => openExportEngine()),
      );
      const document = yield* Effect.promise(() =>
        engine.prepareDocument({
          markdown: [`[[${link}]]`, source, typed].join("\n\n"),
          resolveMap: { citations: { Doe: "doe" } },
        }),
      );
      const html = yield* Effect.promise(() =>
        engine.renderPrepared({
          document,
          format: "html",
          bibliography: items,
          styleXml,
        }),
      );
      const generated = "(Doe, 2020, Kapitel 3, 2nd ed.)";
      const literal = "(Doe, 2020, chap. 3)";
      const spaces = (text: string) => text.replaceAll(/\s+/g, " ");
      expect(
        citations.map(({ content }) => spaces(inlineText(content))),
      ).toEqual([generated, literal]);
      expect(exportedText(html).citations.map(spaces)).toEqual([
        generated,
        generated,
        literal,
      ]);
    }),
  60_000,
);

it.effect(
  "exports the note's IEEE citation and reference list with a one-character Chinese given name",
  () =>
    Effect.gen(function* () {
      const markdown = "[@song]";
      const items: CslItemData[] = [
        {
          id: "song",
          type: "book",
          title: "Research",
          author: [{ family: "宋", given: "健" }],
          issued: { "date-parts": [[2020]] },
        },
      ];
      const styleXml = readOracle().styles.ieee!;
      const note = yield* makeInProcessCitationEngine();
      const { citations, entries } = yield* note.citations({
        items,
        style: { kind: "xml", xml: styleXml },
        citations: [readWrittenCitation(markdown)],
        includeBibliography: true,
      });

      const engine = yield* Effect.acquireDisposable(
        Effect.promise(() => openExportEngine()),
      );
      const document = yield* Effect.promise(() =>
        engine.prepareDocument({
          markdown,
          resolveMap: { citations: {} },
        }),
      );
      const html = yield* Effect.promise(() =>
        engine.renderPrepared({
          document,
          format: "html",
          bibliography: items,
          styleXml,
        }),
      );
      const exported = exportedText(html);
      const noteList = entries.map(({ marker, content }) =>
        [inlineText(marker ?? []), inlineText(content)].join(" "),
      );
      expect(exported.citations).toEqual(
        citations.map(({ content }) => inlineText(content)),
      );
      expect(exported.references).toEqual(noteList);
      expect(noteList[0]).toContain("宋健,");
    }),
  60_000,
);
