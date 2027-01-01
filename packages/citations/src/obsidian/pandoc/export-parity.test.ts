import { it } from "@effect/vitest";
import { Effect } from "effect";
import { expect } from "vitest";

import type { CslItemData } from "@zotlit/db";

import { makeInProcessCitationEngine } from "#__fixtures__/citation-engine.ts";
import { readOracle } from "#__fixtures__/oracle/cases.ts";
import { openExportEngine } from "#__fixtures__/pandoc/export-engine.ts";
import { exportedText } from "#__fixtures__/pandoc/exported-text.ts";
import { inlineText } from "#obsidian/pandoc/inline-content.tsx";
import { readWrittenCitation } from "#worker/citation-index/pandoc.ts";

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
