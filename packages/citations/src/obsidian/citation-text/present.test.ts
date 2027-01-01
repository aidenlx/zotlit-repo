import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import {
  lookupAnswer,
  lookupForWorks,
} from "@zotlit/zotero-reads/__fixtures__/citation-lookup.ts";

import type {
  CitationKeyState,
  CitationSource,
  CitationState,
  DocumentCitations,
} from "./present.ts";
import {
  citationContent,
  citationState,
  citedWorks,
  literalKeyStateOf,
  presentedCitationEqual,
  readingKeys,
  sectionCoordinates,
} from "./present.ts";

import { rendered } from "#__fixtures__/citation-text.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

function citation(source: string): CitationSource {
  const [found] = scanNote(source).citations;
  return {
    source,
    keys: found!.items.map(({ citationKey, start, end }) => ({
      citekey: citationKey,
      start,
      end,
    })),
  };
}

function citedDocument(
  works: Record<string, { indexedKey: string; summary: string }> = {},
): DocumentCitations {
  const entries = Object.entries(works);
  return {
    formatted: new Map(),
    bibliography: null,
    entrySerials: false,
    summaries: new Map(
      entries.map(([, { indexedKey, summary }]) => [indexedKey, summary]),
    ),
    lookup: lookupForWorks(
      new Map(
        entries.map(([citekey, { indexedKey }]) => [citekey, indexedKey]),
      ),
    ),
    literalWorks: new Map(
      entries.map(([citekey, { indexedKey }]) => [citekey, indexedKey]),
    ),
  };
}

describe("citedWorks", () => {
  it.effect("names each work by its Item and summary, in citation order", () =>
    Effect.sync(() => {
      expect(
        citedWorks(
          citation("[see @a, p. 3; -@b]"),
          citedDocument({
            a: { indexedKey: "1/ZETA", summary: "Zeta (2020)" },
            b: { indexedKey: "1/ADAMS", summary: "Adams (2018)" },
          }),
        ),
      ).toEqual([
        { citekey: "a", indexedKey: "1/ZETA", label: "Zeta (2020)" },
        { citekey: "b", indexedKey: "1/ADAMS", label: "Adams (2018)" },
      ]);
    }),
  );

  it.effect("shows a key that reaches no item by its raw citekey", () =>
    Effect.sync(() => {
      expect(
        citedWorks(
          citation("[@a; @ghost]"),
          citedDocument({
            a: { indexedKey: "1/ZETA", summary: "Zeta (2020)" },
          }),
        ),
      ).toEqual([
        { citekey: "a", indexedKey: "1/ZETA", label: "Zeta (2020)" },
        { citekey: "ghost", indexedKey: undefined, label: "@ghost" },
      ]);
    }),
  );

  it.effect("names a repeated key once", () =>
    Effect.sync(() => {
      expect(
        citedWorks(citation("[@a; @b; @a]"), citedDocument()).map(
          (work) => work.citekey,
        ),
      ).toEqual(["a", "b"]);
    }),
  );
});

describe("citationState", () => {
  const stateFor = (
    ...states: readonly CitationKeyState[]
  ): CitationState | undefined => citationState(states);

  it.effect(
    "reads a cluster of resolved and missing keys as partly unresolved",
    () =>
      Effect.sync(() => {
        expect(stateFor("resolved", "missing")).toBe("partially-unresolved");
      }),
  );

  it.effect(
    "reads a key naming several Items as ambiguous, beside resolved keys",
    () =>
      Effect.sync(() => {
        expect(stateFor("ambiguous")).toBe("ambiguous");
        expect(stateFor("resolved", "ambiguous")).toBe("ambiguous");
      }),
  );

  it.effect("lets a missing key outrank ambiguity in a mixed cluster", () =>
    Effect.sync(() => {
      expect(stateFor("ambiguous", "missing")).toBe("unresolved");
      expect(stateFor("resolved", "ambiguous", "missing")).toBe(
        "partially-unresolved",
      );
    }),
  );

  it.effect("keeps a pending citation neutral", () =>
    Effect.sync(() => {
      expect(stateFor("pending")).toBe("pending");
      expect(stateFor("resolved", "pending")).toBe("pending");
    }),
  );
});

describe("literalKeyStateOf", () => {
  const citations = {
    ...citedDocument({ a: { indexedKey: "1/ZETA", summary: "Zeta (2020)" } }),
    lookup: lookupAnswer({
      a: {
        kind: "unique",
        item: { itemID: 1, libraryID: 1, key: "ZETA", indexedKey: "1/ZETA" },
      },
      b: {
        kind: "unique",
        item: {
          itemID: 2,
          libraryID: 1,
          key: "UNREAD",
          indexedKey: "1/UNREAD",
        },
      },
      twin: { kind: "ambiguous", candidates: [] },
      ghost: { kind: "missing" },
    }),
  };

  it.effect("reads a key that reached no work by what the snapshot names", () =>
    Effect.sync(() => {
      expect(literalKeyStateOf(citations)("twin")).toBe("ambiguous");
      expect(literalKeyStateOf(citations)("ghost")).toBe("missing");
    }),
  );

  it.effect(
    "reads a key whose Item the document could not read as missing",
    () =>
      Effect.sync(() => {
        expect(literalKeyStateOf(citations)("b")).toBe("missing");
      }),
  );
});

describe("presentedCitationEqual", () => {
  it.effect("compares rendered text and Entry Serials", () =>
    Effect.sync(() => {
      const citation = { text: rendered("Zeta (2020)"), serials: [1] };

      expect(
        presentedCitationEqual(citation, {
          text: rendered("Zeta (2020)"),
          serials: [1],
        }),
      ).toBe(true);
      expect(
        presentedCitationEqual(citation, {
          text: rendered("Adams (2018)"),
          serials: [1],
        }),
      ).toBe(false);
      expect(
        presentedCitationEqual(citation, {
          text: rendered("Zeta (2020)"),
          serials: [2],
        }),
      ).toBe(false);
    }),
  );
});

describe("citationContent", () => {
  const HELD: DocumentCitations = {
    formatted: new Map([
      [
        "[@a]",
        [
          { start: 6, text: rendered("(Zeta 2020)"), serials: [] },
          { start: 20, text: rendered("(ibid.)"), serials: [] },
        ],
      ],
    ]),
    bibliography: null,
    entrySerials: false,
    summaries: new Map([["ALPHA234", "Zeta (2020)"]]),
    lookup: lookupForWorks(new Map([["a", "ALPHA234"]])),
    literalWorks: new Map([["a", "ALPHA234"]]),
  };
  const CITATION = citation("[@a]");

  it.effect(
    "keeps source presentation when no complete formatted result exists",
    () =>
      Effect.sync(() => {
        expect(
          citationContent(citation("[see @a, p. 3]"), {
            formatted: new Map(),
            bibliography: null,
            entrySerials: false,
            summaries: new Map([["ALPHA234", "Zeta (2020)"]]),
            lookup: lookupForWorks(new Map([["a", "ALPHA234"]])),
            literalWorks: new Map([["a", "ALPHA234"]]),
          }),
        ).toBeNull();
      }),
  );

  it.effect("shows the text of the occurrence an editor offset names", () =>
    Effect.sync(() => {
      expect(
        citationContent(CITATION, HELD, { kind: "offset", start: 20 })?.text
          .content,
      ).toEqual(rendered("(ibid.)").content);
    }),
  );

  it.effect(
    "falls back to the first occurrence where a coordinate reaches none",
    () =>
      Effect.sync(() => {
        for (const at of [
          undefined,
          { kind: "offset", start: 21 },
          { kind: "section", from: 14, to: 25, ordinal: 1 },
        ] as const) {
          expect(citationContent(CITATION, HELD, at)?.text.content).toEqual(
            rendered("(Zeta 2020)").content,
          );
        }
      }),
  );
});

describe("sectionCoordinates", () => {
  it.effect(
    "counts the occurrences of one identity the section shows, in its order",
    () =>
      Effect.sync(() => {
        expect(
          sectionCoordinates(
            [citation("[@a]"), citation("[@b]"), citation("[@a]")],
            { from: 14, to: 40 },
          ),
        ).toEqual([
          { kind: "section", from: 14, to: 40, ordinal: 0 },
          { kind: "section", from: 14, to: 40, ordinal: 0 },
          { kind: "section", from: 14, to: 40, ordinal: 1 },
        ]);
      }),
  );

  it.effect(
    "names no coordinate at all for a section Obsidian places nowhere",
    () =>
      Effect.sync(() => {
        expect(sectionCoordinates([citation("[@a]")], null)).toEqual([
          undefined,
        ]);
      }),
  );
});

it("looks up a smart double quote by its straight source quote", () => {
  expect(readingKeys("[“see” @a]", false)).toEqual(
    readingKeys('["see" @a]', false),
  );
});
