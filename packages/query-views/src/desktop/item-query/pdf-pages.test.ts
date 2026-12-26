import type { PageOfPdf } from "#__fixtures__/item-query/search-cli.ts";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { parseAnchorSubpath } from "@zotlit/shared/anchor-link";

import { guideCommands } from "#__fixtures__/item-query/guide-commands.ts";
import { searchCli } from "#__fixtures__/item-query/search-cli.ts";
import {
  FIXTURE_LIBRARY,
  openSearchDatabase,
} from "#__fixtures__/item-query/search-scenario.ts";
import { HOST } from "#worker/item-query/advice.ts";
import { pdfPagesSection } from "#worker/item-query/search-guide.ts";

const PAGES: readonly PageOfPdf[] = [
  {
    key: "PDF2LIVE",
    pageIndex: 3,
    pageLabel: "705",
    text: "Gephi draws large networks, also of 数据库.",
  },
  {
    key: "PDF2LIVE",
    pageIndex: 4,
    pageLabel: null,
    text: "Other networks have a sampling error.",
  },
];

interface Answer {
  readonly ok: boolean;
  readonly request: Readonly<Record<string, unknown>>;
  readonly warnings: readonly {
    code: string;
    message: string;
    hint: string;
  }[];
  readonly search?: { readonly indexes: readonly { index: string }[] };
  readonly rows: readonly {
    readonly indexedKey: string;
    readonly values: {
      readonly matchCount: number;
      readonly matches: readonly { kind: string; link?: string }[];
    };
  }[];
  readonly diagnostic: {
    readonly message: string;
    readonly report: readonly string[];
  };
}

const ask = Effect.fnUntraced(function* (
  args: Record<string, string>,
  pdfsReadBefore?: number,
) {
  const database = yield* Effect.acquireDisposable(
    Effect.sync(openSearchDatabase),
  );
  const run = yield* searchCli(database.db, { pages: PAGES, pdfsReadBefore });
  const answer = yield* run(args);
  return JSON.parse(answer) as Answer;
});

const FIELDS = "matches,matchCount";

describe.skipIf(FIXTURE_LIBRARY === null)("search-in of zotlit:query", () => {
  it.effect("gives the paper, the PDF, the page and the passage", () =>
    Effect.gen(function* () {
      const { rows, warnings, request } = yield* ask({
        search: "networks",
        "search-in": "page",
        fields: FIELDS,
      });

      expect(warnings).toEqual([]);
      expect(request).toMatchObject({ "search-in": ["page"] });
      const [labelled] = rows[0]!.values.matches;
      expect(rows).toEqual([
        {
          indexedKey: "ART2FULL",
          values: {
            matchCount: 2,
            matches: [
              {
                kind: "page",
                key: "PDF2LIVE",
                field: "page",
                pageLabel: "705",
                snippet: PAGES[0]!.text,
                ranges: [[18, 26]],
                pdfPage: 4,
                link: labelled!.link,
              },
              {
                kind: "page",
                key: "PDF2LIVE",
                field: "page",
                snippet: PAGES[1]!.text,
                ranges: [[6, 14]],
                pdfPage: 5,
                link: rows[0]!.values.matches[1]!.link,
              },
            ],
          },
        },
      ]);
      expect(parseAnchorSubpath(labelled!.link!)).toMatchObject({
        exact: "networks",
        suffix: ", also of 数据库.",
        hint: { pageIndex: 3 },
      });
    }),
  );

  it.effect("reads no page when the request does not name them", () =>
    Effect.gen(function* () {
      const nowhereElse = yield* ask({ search: "networks" });
      expect(nowhereElse.rows).toEqual([]);

      const { rows, search, request } = yield* ask({
        search: "sampling",
        fields: FIELDS,
      });
      const kinds = rows.flatMap(({ values }) =>
        values.matches.map(({ kind }) => kind),
      );
      expect(kinds).toContain("annotation");
      expect(kinds).not.toContain("page");
      expect(search!.indexes.map(({ index }) => index)).toEqual([
        "items",
        "units",
      ]);
      expect(request).not.toHaveProperty("search-in");
    }),
  );

  it.effect.each([
    { pdfsReadBefore: 0, says: "did not look in the pages of any PDF" },
    { pdfsReadBefore: 12, says: "the PDFs that it read before (12)" },
  ])(
    "warns that the reading is off with $pdfsReadBefore PDFs read before",
    ({ pdfsReadBefore, says }) =>
      Effect.gen(function* () {
        const inPages = { search: "neuroplasticity", "search-in": "page" };
        const { rows, warnings } = yield* ask(inPages, pdfsReadBefore);
        expect(rows).toEqual([]);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]!.code).toBe("search-incomplete");
        expect(warnings[0]!.message).toContain(says);
        expect(warnings[0]!.hint).toContain(
          'Turn on "Read PDFs for search" in the ZotLit settings',
        );

        const elsewhere = yield* ask({ search: "sampling" }, pdfsReadBefore);
        expect(elsewhere.warnings).toEqual([]);
      }),
  );

  it.effect.each<{ args: Record<string, string>; says: string }>([
    { args: { "search-in": "page" }, says: "the request has no search" },
    {
      args: { "search-in": "page", search: "tag:a" },
      says: "the search has only conditions",
    },
    { args: { "search-in": "[]", search: "a" }, says: "search-in is empty" },
    {
      args: { "search-in": "page", search: "a", from: "annotations" },
      says: 'search-in[0] is "page"',
    },
    {
      args: { "search-in": "pages", search: "a" },
      says: "must be one of item, annotation, note, abstract, page",
    },
  ])("refuses $args with a message that names the argument", ({ args, says }) =>
    Effect.gen(function* () {
      const { ok, diagnostic } = yield* ask(args);
      expect(ok).toBe(false);
      expect(diagnostic.message).toContain(says);
    }),
  );

  it.effect("tells one problem when the search itself has a mistake", () =>
    Effect.gen(function* () {
      const { diagnostic } = yield* ask({
        search: "type:book OR year:2020",
        "search-in": "page",
      });
      expect(diagnostic.report.join("\n")).not.toContain("search-in");
    }),
  );

  it.effect("finds a page with each example of the guide", () =>
    Effect.gen(function* () {
      const examples = [...guideCommands(pdfPagesSection(HOST.plugin).text)];
      expect(examples).toHaveLength(2);
      for (const { line, args } of examples) {
        const { rows, warnings } = yield* ask(args);
        expect(warnings, line).toEqual([]);
        expect(rows[0]?.values.matches[0], line).toMatchObject({
          kind: "page",
          pdfPage: 4,
        });
      }
    }),
  );
});
