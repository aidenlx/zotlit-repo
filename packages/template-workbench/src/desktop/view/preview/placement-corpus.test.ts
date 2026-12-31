// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, describe, expect } from "vitest";

import { rendered } from "@zotlit/citations/__fixtures__/citation-text.ts";
import { readPlacementCorpus } from "@zotlit/citations/__fixtures__/placement/corpus.ts";
import {
  elementOf,
  labelled,
  shown,
} from "@zotlit/citations/__fixtures__/placement/replay.ts";
import { inProcessParseClient } from "@zotlit/citations/core/citation-parse/in-process.ts";

import { presentCitations } from "./markdown.tsx";

const works =
  /^(?:wittNebulinRegulatesThin2006|wallgren-petterssonDistalMyopathyCaused2007)$/;

afterEach(() => {
  document.body.replaceChildren();
});

describe.each(
  readPlacementCorpus().cases.flatMap(({ elements, ...note }) =>
    elements
      .filter(({ surfaces }) => surfaces.includes("workbench"))
      .map((element) => ({ ...note, ...element })),
  ),
)("$kind in $container", ({ note, citations, html, parents, expected }) => {
  it.effect("shows each citation at its place in the preview", () =>
    Effect.gen(function* () {
      const { record } = yield* inProcessParseClient.parse({
        path: "",
        generation: 0,
        text: note,
      });
      const cited = record.citations.filter(({ keys }) =>
        keys.every(({ citekey }) => works.test(citekey)),
      );
      const labels = labelled(citations, cited);
      const el = elementOf(html, parents);
      yield* Effect.promise(() =>
        presentCitations(
          el,
          cited.map((citation, i) => ({
            ...citation,
            display: citation.display ?? null,
            source: note.slice(citation.start, citation.end),
            keys: citation.keys.map((key) => ({
              ...key,
              start: key.start - citation.start,
              end: key.end - citation.start,
            })),
            links: [],
            text: rendered(labels[i]!),
            serials: [],
          })),
          { markdown: note, parseElements: inProcessParseClient.parseElements },
        ),
      );

      const result = shown(el, expected);
      expect(result.actual).toEqual(result.expected);
    }),
  );
});
