import type { OracleUnit } from "#__fixtures__/item-query/search-oracle.ts";
import { describe, expect, layer } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { parseSearch as parseSearchBeforeOr } from "@zotlit/shared/__fixtures__/search-string-before-or";
import { parseSearch } from "@zotlit/shared/search-string";
import type { SearchGroup } from "@zotlit/shared/search-string";
import {
  FIXTURE_LIBRARY,
  withSearchTokenizer,
} from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import {
  unitLibrarySeed,
  unitsBuilt,
} from "@zotlit/zotero-reads/__fixtures__/unit-library.ts";
import {
  mobileWebApiSource,
  nodeWebApiSource,
  seededApi,
} from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { makeInProcessClient } from "@zotlit/zotero-reads/worker/in-process.ts";
import {
  ItemSearch,
  layerFullTextItemSearch,
} from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerAbsentFileSystem } from "@zotlit/zotero-reads/worker/serve-web-api.ts";

import {
  tokenizer,
  unitMatcher,
} from "#__fixtures__/item-query/search-oracle.ts";

const ACCOUNT = { userID: 42, username: "reader" } as const;
const TEXTS = 5000;
const SEARCHES = 5000;
const SEED = 0x05_ea_02;
const FIRST_ITEM = 50_000;
const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const KEY_PREFIX = "GN";

const WORDS = [
  "attention",
  "vigilance",
  "memory",
  "posner",
  "review",
  "methods",
  "learning",
  "deep",
  "model",
  "models",
  "network",
  "salience",
  "orienting",
  "or",
  "OR",
  "and",
  "注意力",
  "記憶",
  "研究方法",
] as const;

const NOT_OR = WORDS.filter((word) => word !== "OR");

const TITLES = [
  "Attention (a review of methods)",
  "Deep learning (LeCun et al., 2015)",
  "10.1016/S0140-6736(20)30183-5",
  "f(x) models",
  "1) memory",
  "Memory（短期）",
] as const;

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const next = random(SEED);
const pick = <A>(from: readonly A[]): A =>
  from[Math.floor(next() * from.length)]!;
const some = (most: number, piece: () => string) =>
  Array.from({ length: 1 + Math.floor(next() * most) }, piece).join(" ");
const textPiece = () => (next() < 0.15 ? pick(TITLES) : pick(WORDS));

const keyOf = (index: number) =>
  `${KEY_PREFIX}${Array.from({ length: 6 }, (_, place) => KEY_CHARACTERS[Math.floor(index / KEY_CHARACTERS.length ** place) % KEY_CHARACTERS.length]).join("")}`;

const UNITS = Array.from({ length: TEXTS }, (_, index) => ({
  itemID: FIRST_ITEM + index,
  key: keyOf(index),
  text: some(6, textPiece),
  comment: next() < 0.5 ? "" : some(4, textPiece),
}));

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

const SEED_SQL = `${unitLibrarySeed()}
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    ${UNITS.map(({ itemID, key }) => `(${itemID}, 4, '2001-01-01 00:00:00', '2001-01-01 00:00:00', 1, '${key}')`).join(",\n    ")};
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    ${UNITS.map(({ itemID, text, comment }) => `(${itemID}, 101, 1, ${quote(text)}, ${quote(comment)}, '#ffd400', '00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}')`).join(",\n    ")};
`;

type Kind = "words" | "title";

function searchOf(): { readonly text: string; readonly kind: Kind } {
  if (next() < 0.2) {
    const title = pick(TITLES).split(" ");
    const start = Math.floor(next() * title.length);
    const part = title.slice(start, start + 1 + Math.floor(next() * 3));
    return {
      text: [...part, ...(next() < 0.3 ? [pick(NOT_OR)] : [])].join(" "),
      kind: "title",
    };
  }
  const long = WORDS.filter((word) => word.length >= 7);
  const pieces: (() => string)[] = [
    () => pick(WORDS),
    () => pick(WORDS),
    () => {
      const word = pick(long);
      return word.slice(0, 5 + Math.floor(next() * (word.length - 5)));
    },
    () => `"${pick(WORDS)} ${pick(WORDS)}"`,
    () => `-${pick(WORDS)}`,
    () => pick(pick(TITLES).split(" ")),
  ];
  const count =
    next() < 0.04 ? 14 + Math.floor(next() * 8) : 1 + Math.floor(next() * 5);
  const terms = Array.from({ length: count }, () => pick(pieces)());
  const parts: string[] = [];
  for (const term of terms)
    if (parts.length > 0 && next() < 0.45)
      parts.push(`${parts.pop()!} OR ${term}`);
    else parts.push(term);
  const text = parts
    .map((part) => (part.includes(" OR ") && next() < 0.4 ? `(${part})` : part))
    .join(" ");
  return { text: next() < 0.05 ? `${text} OR` : text, kind: "words" };
}

const SEARCH_TEXTS = Array.from({ length: SEARCHES }, searchOf);

const groupsOf = ({
  text,
  kind,
}: {
  readonly text: string;
  readonly kind: Kind;
}) =>
  kind === "title"
    ? parseSearchBeforeOr(text, []).terms.map((term): SearchGroup => [term])
    : parseSearch(text, []).terms;

const directory = mkdtempSync(join(tmpdir(), "zotlit-search-groups-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

class Search extends Context.Service<Search, ItemSearch["Service"]>()(
  "zotlit/query-views/SearchGroupSearch",
) {}

const SOURCES = [
  {
    name: "node:sqlite",
    connection: () =>
      Layer.merge(
        nodeWebApiSource(seededApi(SEED_SQL, ACCOUNT), {
          directory: mkdtempSync(join(directory, "node-")),
          searchTokenizer: { library: FIXTURE_LIBRARY!, version: 1 },
        }),
        layerAbsentFileSystem,
      ),
  },
  {
    name: "the SQLite Engine",
    connection: () =>
      Layer.merge(
        mobileWebApiSource(seededApi(SEED_SQL, ACCOUNT)),
        layerAbsentFileSystem,
      ),
  },
] as const;

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

const builtSearch = (source: (typeof SOURCES)[number]) =>
  Layer.effect(Search)(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        Layer.provideMerge(
          layerFullTextItemSearch({ slipTerms: 8, unitWindow: TEXTS * 2 }),
          source.connection(),
        ),
      );
      const search = Context.get(context, ItemSearch);
      const reads = yield* makeInProcessClient({
        snapshotRevision,
        itemSearch: Layer.succeed(ItemSearch, search),
      }).pipe(Effect.provideContext(context));
      yield* unitsBuilt(
        reads,
        Effect.map(
          search.find({
            terms: [],
            kinds: ["annotation"],
            libraryIDs: [1],
            hit: null,
          }),
          ({ indexes }) => indexes,
        ),
      );
      return search;
    }),
  );

for (const source of SOURCES)
  describe.skipIf(FIXTURE_LIBRARY === null)(
    `OR groups in the unit index on ${source.name}${skip}`,
    () => {
      layer(builtSearch(source), { timeout: 300_000 })((it) => {
        it.effect(
          `gives the annotations of a plain model for ${SEARCHES} random searches over ${TEXTS} random texts, and the annotations of next for a part of a title with parentheses`,
          () =>
            Effect.gen(function* () {
              const search = yield* Effect.service(Search);
              using sqlite = new DatabaseSync(":memory:", {
                allowExtension: true,
              });
              withSearchTokenizer(sqlite);
              const tokens = tokenizer(sqlite);
              const units: OracleUnit[] = UNITS.map(
                ({ itemID, key, text, comment }) => ({
                  kind: "annotation",
                  key,
                  libraryID: 1,
                  itemID,
                  attachmentID: 101,
                  paperID: 1,
                  texts: { text, comment },
                  fields: [tokens(text), tokens(comment)],
                }),
              );
              const differences: unknown[] = [];
              const counts = {
                compared: 0,
                grouped: 0,
                titles: 0,
                cut: 0,
                unsupported: 0,
                matched: 0,
              };
              for (const typed of SEARCH_TEXTS) {
                const read = parseSearch(typed.text, []);
                if (read.unsupported.length > 0) {
                  counts.unsupported++;
                  continue;
                }
                const groups = groupsOf(typed);
                const found = yield* search.find({
                  terms: read.terms,
                  kinds: ["annotation"],
                  libraryIDs: [1],
                  hit: null,
                });
                const cut = found.indexes.some((index) => index.cut);
                const matcher = unitMatcher(groups, tokens);
                if (matcher.cut || cut) {
                  counts.cut++;
                  if (matcher.cut !== cut)
                    differences.push({
                      search: typed.text,
                      engine: { cut },
                      model: { cut: matcher.cut },
                    });
                  continue;
                }
                const engine = found.hits
                  .map(({ key }) => key)
                  .filter((key) => key.startsWith(KEY_PREFIX))
                  .toSorted();
                const model = units
                  .filter((unit) => matcher.matches(unit))
                  .map(({ key }) => key)
                  .toSorted();
                counts.compared++;
                if (typed.kind === "title") counts.titles++;
                if (groups.some((group) => group.length > 1)) counts.grouped++;
                if (model.length > 0) counts.matched++;
                if (JSON.stringify(engine) !== JSON.stringify(model))
                  differences.push({
                    search: typed.text,
                    engine: engine.length,
                    model: model.length,
                    onlyEngine: engine
                      .filter((key) => !model.includes(key))
                      .slice(0, 3),
                    onlyModel: model
                      .filter((key) => !engine.includes(key))
                      .slice(0, 3),
                  });
              }
              expect(differences.slice(0, 5)).toEqual([]);
              expect({
                compared: counts.compared > SEARCHES * 0.7,
                grouped: counts.grouped > SEARCHES / 4,
                titles: counts.titles > SEARCHES / 10,
                matched: counts.matched > SEARCHES / 2,
                cut: counts.cut > 0,
                unsupported: counts.unsupported > 0,
              }).toEqual({
                compared: true,
                grouped: true,
                titles: true,
                matched: true,
                cut: true,
                unsupported: true,
              });
            }),
          600_000,
        );
      });
    },
  );
