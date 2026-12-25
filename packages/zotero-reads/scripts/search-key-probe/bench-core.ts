// The timed part of the probe, for the Chromium worker and for Node. One key is one search text as it stands after the
// key. `find` is the read of the index alone (SearchPort.find, what the verifier of the change that finds letters inside a word called the engine read);
// `answer` is the whole Items query of the Search View: find, the rows of the page of 30 papers, and the marks.
import { Effect } from "effect";

import type { ZoteroDatabase } from "@zotlit/db";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
import type {
  SearchKind,
  SearchPort,
  SearchRequest,
  SortSpec,
} from "@zotlit/item-query";
import {
  collectQuery,
  ItemQuerySearch,
  ITEMS,
  NO_PDF_TEXT,
  noCitations,
} from "@zotlit/item-query";
import { parseSearch } from "@zotlit/shared/search-string";

// oxlint-disable-next-line no-restricted-imports -- the probe measures a read that its package does not export.
import { readSearchValues } from "../../../query-views/src/worker/item-query/search-values.ts";

import { fullTextSearch } from "#worker/full-text.ts";
import { withItemQueryScheduler } from "#worker/item-scan.ts";
import {
  findUnits,
  markUnits,
  namedPapers,
  newestPapers,
} from "#worker/unit-search.ts";

export interface Key {
  readonly text: string;
  readonly kind: string;
  /** For `conditions`: the sort of the Search View. */
  readonly sort?: readonly SortSpec[];
  /** For `conditions`: the read of the popup that starts just before the search, or alone when `only` is true. */
  readonly popup?: {
    readonly typed: string;
    readonly search: string | null;
    readonly only?: boolean;
  };
  /** For `conditions`: the index of the papers is behind the library, as it is after a sync. */
  readonly updating?: boolean;
  readonly groups?: readonly number[];
}

/** `conditions` is the Items query of the Search View with its real walk of the newest papers and its real names read. */
export type Mode = "find" | "answer" | "suggest" | "conditions";

export interface Measured {
  readonly text: string;
  readonly kind: string;
  /** Wall time of the key in ms, one per round. */
  readonly ms: number[];
  /** Of the last round: ms and statements per phase. */
  readonly phases: Record<string, number>;
  readonly statements: number;
  /** Hits, inside hits and a hash of the order, so that two arms can be compared. */
  readonly hits: number;
  readonly inside: number;
  readonly order: number;
  /** The first 10 of the answer. */
  readonly first?: readonly string[];
  readonly cloneMs?: number;
  readonly peak: number;
}

const PHASES: readonly (readonly [string, RegExp])[] = [
  ["inside units", /"?unitEnds"?/u],
  ["inside papers", /from "itemEnds"/u],
  ["starts units", /bm25\(unitIndex/u],
  ["starts papers", /itemIndex match|bm25\(itemIndex/u],
  ["unit rows", /unitIndexUnits as u on u\.unitID = r\.value/u],
  ["paper rows", /itemIndexItems as d on d\.itemID = r\.value/u],
  ["citation key", /citationKey/u],
  ["marks", /zot_highlight|zot_note_text/u],
  ["tokens", /zot_tokens/u],
];
let wholeStatements = false;
const phaseOf = (text: string) =>
  PHASES.find(([, test]) => test.test(text))?.[0] ??
  (wholeStatements ? text.replaceAll(/\s+/gu, " ").slice(0, 400) : "other");

const now = () => performance.now();

/** The same database with the time of each statement by phase. */
export function timed(db: ZoteroDatabase) {
  let phases: Record<string, number> = {};
  let statements = 0;
  const wrap =
    (method: "all" | "get") =>
    (statement: string | { readonly text: string }) => {
      const start = now();
      try {
        return Reflect.apply(db[method], db, [statement]) as unknown;
      } finally {
        const phase = phaseOf(
          typeof statement === "string" ? statement : statement.text,
        );
        phases[phase] = (phases[phase] ?? 0) + now() - start;
        statements++;
      }
    };
  const all = wrap("all");
  const get = wrap("get");
  const proxy = new Proxy(db, {
    get: (target, name) => {
      if (name === "all") return all;
      if (name === "get") return get;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function"
        ? (value as (...values: unknown[]) => unknown).bind(target)
        : value;
    },
  });
  return {
    db: proxy,
    take: () => {
      const taken = { phases, statements };
      phases = {};
      statements = 0;
      return taken;
    },
  };
}

const READY = { _tag: "Ready", updating: false } as const;
export const VIEW_KINDS: readonly SearchKind[] = [
  "item",
  "annotation",
  "abstract",
];
const FIELDS = [
  "title",
  "creatorLine",
  "date.year",
  "attachments[].fileType",
  "matches",
  "matchCount",
];

const hash = (values: readonly string[]) => {
  let h = 2166136261;
  for (const value of values)
    for (let i = 0; i < value.length; i++)
      h = Math.imul(h ^ value.charCodeAt(i), 16777619);
  return h >>> 0;
};

export interface BenchOptions {
  readonly mode: Mode;
  readonly rounds: number;
  readonly textStart: number;
  readonly kinds?: readonly SearchKind[];
  readonly peak?: () => number;
  readonly limit?: number;
}

export async function bench(
  source: ZoteroDatabase,
  keys: readonly Key[],
  options: BenchOptions,
): Promise<Measured[]> {
  const {
    mode,
    rounds,
    textStart,
    kinds = VIEW_KINDS,
    peak = () => 0,
  } = options;
  wholeStatements = mode === "conditions";
  const { db, take } = timed(source);
  let updating = false;
  const readWith = <A>(f: (client: ZoteroDatabase) => A) =>
    Effect.sync(() => f(db));
  const find = (request: SearchRequest) =>
    findUnits(readWith, request, {
      items: { ...READY, updating },
      unitsUpdating: false,
      textStart,
    });
  const port = {
    find,
    findNext: (request, cursor) =>
      findUnits(readWith, request, {
        items: READY,
        unitsUpdating: false,
        textStart,
        cursor,
      }),
    namedPapers: (request) =>
      wholeStatements
        ? namedPapers(readWith, request, { items: { ...READY, updating } })
        : Effect.succeed(null),
    newestPapers: (limit) =>
      wholeStatements
        ? newestPapers(readWith, limit, { items: { ...READY, updating } })
        : Effect.succeed(null),
    marks: (request) => markUnits(readWith, request, { textStart }),
    citations: () => Effect.succeed(noCitations(NO_PDF_TEXT)),
  } as SearchPort;
  const once = async ({
    text,
    sort,
    popup,
    groups = [],
    updating: behind = false,
  }: Key) => {
    updating = behind;
    const libraries = [
      { libraryID: 1, groupID: null },
      ...groups.map((groupID, at) => ({ libraryID: at + 2, groupID })),
    ];
    const within = <A, E>(read: Effect.Effect<A, E, ItemQueryDatabase>) =>
      Effect.runPromise(
        withItemQueryScheduler(
          read.pipe(
            Effect.provideService(ItemQueryDatabase, {
              client: db,
              budgetBytes: 32 * 2 ** 20,
              ...(mode === "conditions" &&
                !behind && { recentRows: true as const }),
            }),
            Effect.provideService(ItemQuerySearch, port),
          ),
        ),
      );
    const values =
      popup &&
      within(
        readSearchValues(
          { key: "author", search: popup.search, typed: popup.typed },
          libraries,
        ),
      );
    if (popup?.only)
      return {
        ids: ((await values) as { values: { value: string }[] }).values.map(
          ({ value }) => value,
        ),
        inside: 0,
        value: null,
      };
    if (mode === "suggest") {
      const hits = await Effect.runPromise(
        withItemQueryScheduler(
          fullTextSearch(readWith, {
            libraryIDs: [1],
            query: text,
            limit: options.limit ?? 50,
            slipTerms: 8,
          }),
        ),
      );
      return {
        ids: hits.map(({ itemID }) => String(itemID)),
        inside: 0,
        value: hits,
      };
    }
    if (mode === "find") {
      const terms = parseSearch(text, []).terms;
      const found = await Effect.runPromise(
        withItemQueryScheduler(
          find({
            terms,
            kinds,
            libraryIDs: [1],
            hit: null,
            otherMatchesShown: 3,
          }),
        ),
      );
      return {
        ids: found.hits.map(({ kind, itemID }) => `${kind}${itemID}`),
        inside: found.hits.filter((hit) => hit.inside).length,
        value: found,
      };
    }
    const words =
      mode === "answer" ||
      parseSearch(text, [
        "tag",
        "author",
        "year",
        "type",
        "collection",
        "color",
      ]).terms.length > 0;
    const found = await within(
      collectQuery(ITEMS, {
        libraries,
        search: text,
        ...(words && { searchKinds: kinds }),
        fields: words ? FIELDS : FIELDS.slice(0, 4),
        ...(sort && { sort }),
        limit: 30,
        countMode: "at-least",
      }),
    );
    if (values) after = values;
    return {
      ids: (found.rows ?? []).map(({ indexedKey }) => indexedKey),
      inside: 0,
      value: found,
    };
  };
  let after: Promise<unknown> | undefined;
  const measured = keys.map(({ text, kind }) => ({
    text,
    kind,
    ms: [] as number[],
    phases: {},
    statements: 0,
    hits: 0,
    inside: 0,
    order: 0,
    peak: 0,
  }));
  for (let round = 0; round < rounds; round++)
    for (const [index, key] of keys.entries()) {
      const row = measured[index]!;
      take();
      peak();
      const start = now();
      const { ids, inside, value } = await once(key);
      row.ms.push(now() - start);
      await after;
      after = undefined;
      Object.assign(row, take(), {
        hits: ids.length,
        inside,
        order: hash(ids),
        first: ids.slice(0, 10),
        peak: Math.max(row.peak, peak()),
      });
      if (mode === "answer") {
        const clone = now();
        structuredClone(value);
        (row as { cloneMs?: number }).cloneMs = now() - clone;
      }
    }
  return measured;
}
