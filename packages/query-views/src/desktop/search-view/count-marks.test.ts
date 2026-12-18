import type { Ask, Shown } from "#core/search-view/model.ts";
import type { QueryViewRequest } from "#worker/item-query/query-view.ts";
import type { QueryTypedJob } from "#worker/item-query/worker-protocol.ts";
import { describe, expect, it, layer } from "@effect/vitest";
import { Context, Deferred, Effect, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { regex } from "@zotlit/config/regex";
import type { SearchIndexCoverage } from "@zotlit/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { FIXTURE_LIBRARY } from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import { unitsBuilt } from "@zotlit/zotero-reads/__fixtures__/unit-library.ts";
import {
  mobileWebApiSource,
  seededApi,
} from "@zotlit/zotero-reads/__fixtures__/web-api.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { makeInProcessClient } from "@zotlit/zotero-reads/worker/in-process.ts";
import { layerFullTextItemSearch } from "@zotlit/zotero-reads/worker/item-search.ts";
import { layerAbsentFileSystem } from "@zotlit/zotero-reads/worker/serve-web-api.ts";

import {
  localIndexSkip,
  localZoteroFile,
  makeHold,
  opened,
  openLocal,
  released,
} from "#__fixtures__/item-query/local-index.ts";
import { random } from "#__fixtures__/item-query/search-generators.ts";
import { papersRequest, readAnswer } from "#core/search-view/answer.ts";
import {
  atLeast,
  countText,
  kindCounts,
  liveText,
  moreHits,
  moreHitsText,
} from "#core/search-view/presentation.ts";
import { QUERY_COMMAND } from "#worker/item-query/contract.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";

const SEED = 0x13_57;
const PAPERS = 300;
const LONG_SEARCHES = 500;
const SHORT_SEARCHES = 200;
/** A unit window that the common words of the library fill, so that their searches are cut. */
const CUT_WINDOW = 60;

/** No word is the start of another, so the prefix match of the last word finds only the word itself. */
const WORDS = [
  ["amber", 12],
  ["birch", 9],
  ["cobalt", 7],
  ["delta", 6],
  ["ember", 5],
  ["fjord", 4],
  ["garnet", 3],
  ["harbor", 3],
  ["indigo", 2],
  ["juniper", 2],
  ["kelvin", 1],
  ["lumen", 1],
] as const;

const COLORS = {
  yellow: "#ffd400",
  red: "#ff6666",
  green: "#5fb236",
  blue: "#2ea8e5",
} as const;

type Color = keyof typeof COLORS;

interface Annotation {
  readonly itemID: number;
  readonly key: string;
  readonly text: readonly string[];
  readonly comment: readonly string[];
  readonly color: Color;
}

interface LibraryPaper {
  readonly itemID: number;
  readonly key: string;
  readonly book: boolean;
  readonly year: number;
  readonly title: readonly string[];
  readonly abstract: readonly string[] | null;
  readonly pdfs: readonly {
    readonly itemID: number;
    readonly key: string;
    readonly annotations: readonly Annotation[];
  }[];
}

const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const keyOf = (prefix: string, index: number) =>
  `${prefix}${Array.from({ length: 8 - prefix.length }, (_, place) => KEY_CHARACTERS[Math.floor(index / KEY_CHARACTERS.length ** place) % KEY_CHARACTERS.length]).join("")}`;

function makeLibrary(next: () => number): readonly LibraryPaper[] {
  const total = WORDS.reduce((sum, [, weight]) => sum + weight, 0);
  const word = () => {
    let at = next() * total;
    return WORDS.find(([, weight]) => (at -= weight) < 0)?.[0] ?? "amber";
  };
  const between = (low: number, high: number) =>
    low + Math.floor(next() * (high - low + 1));
  const words = (low: number, high: number) =>
    Array.from({ length: between(low, high) }, word);
  const colors = Object.keys(COLORS) as Color[];
  let pdfID = 10_000;
  let annotationID = 20_000;
  return Array.from({ length: PAPERS }, (_, index): LibraryPaper => {
    const pdfs = Array.from(
      { length: next() < 0.2 ? 0 : next() < 0.75 ? 1 : 2 },
      () => {
        const itemID = pdfID++;
        return {
          itemID,
          key: keyOf("FA", itemID - 10_000),
          annotations: Array.from({ length: between(0, 6) }, (): Annotation => {
            const id = annotationID++;
            const text = next() < 0.7 ? words(1, 4) : [];
            const comment = next() < 0.5 ? words(1, 3) : [];
            return {
              itemID: id,
              key: keyOf("NA", id - 20_000),
              text: text.length + comment.length === 0 ? words(1, 2) : text,
              comment,
              color: colors[Math.floor(next() * colors.length)]!,
            };
          }),
        };
      },
    );
    return {
      itemID: index + 1,
      key: keyOf("PA", index),
      book: next() < 0.3,
      year: between(1990, 2020),
      title: words(1, 4),
      abstract: next() < 0.6 ? words(2, 6) : null,
      pdfs,
    };
  });
}

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

function seedOf(papers: readonly LibraryPaper[]): string {
  const values: string[] = [];
  const valueOf = (value: string) => {
    values.push(value);
    return values.length;
  };
  const items: string[] = [];
  const data: string[] = [];
  const attachments: string[] = [];
  const annotations: string[] = [];
  const added = "'2001-01-01 00:00:00'";
  for (const paper of papers) {
    items.push(
      `(${paper.itemID}, ${paper.book ? 2 : 1}, ${added}, ${added}, 1, '${paper.key}')`,
    );
    data.push(
      `(${paper.itemID}, 10, ${valueOf(paper.title.join(" "))})`,
      `(${paper.itemID}, 12, ${valueOf(String(paper.year))})`,
    );
    if (paper.abstract)
      data.push(`(${paper.itemID}, 20, ${valueOf(paper.abstract.join(" "))})`);
    for (const pdf of paper.pdfs) {
      items.push(`(${pdf.itemID}, 3, ${added}, ${added}, 1, '${pdf.key}')`);
      attachments.push(
        `(${pdf.itemID}, ${paper.itemID}, 0, 'application/pdf', 'storage:${pdf.key}.pdf')`,
      );
      for (const [place, annotation] of pdf.annotations.entries()) {
        items.push(
          `(${annotation.itemID}, 4, ${added}, ${added}, 1, '${annotation.key}')`,
        );
        annotations.push(
          `(${annotation.itemID}, ${pdf.itemID}, 1, ${quote(annotation.text.join(" "))}, ${quote(annotation.comment.join(" "))}, '${COLORS[annotation.color]}', '${String(place).padStart(5, "0")}|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}')`,
        );
      }
    }
  }
  return `
    insert into version (schema, version) values ('userdata', 129);
    insert into libraries (libraryID, type, version, clientVersion) values (1, 'user', 1, 1);
    insert into settings (setting, key, value) values ('account', 'userID', 42), ('account', 'username', 'reader');
    insert into itemTypes (itemTypeID, typeName) values (1, 'journalArticle'), (2, 'book'), (3, 'attachment'), (4, 'annotation');
    insert into fieldsCombined (fieldID, fieldName, custom) values (10, 'title', 0), (12, 'date', 0), (20, 'abstractNote', 0);
    insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values ${items.join(", ")};
    insert into itemDataValues (valueID, value) values ${values.map((value, at) => `(${at + 1}, ${quote(value)})`).join(", ")};
    insert into itemData (itemID, fieldID, valueID) values ${data.join(", ")};
    insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values ${attachments.join(", ")};
    insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values ${annotations.join(", ")};`;
}

/** A word, or a phrase of several words; an excluded term stands alone in its group. */
interface Term {
  readonly words: readonly string[];
  readonly excluded: boolean;
}

interface Search {
  /** Groups of alternatives joined with OR; the groups are all needed. */
  readonly groups: readonly (readonly Term[])[];
  readonly year?: number;
  readonly book?: true;
  readonly color?: Color;
}

const termText = ({ words, excluded }: Term) =>
  `${excluded ? "-" : ""}${words.length > 1 ? `"${words.join(" ")}"` : words[0]}`;

const searchText = ({ groups, year, book, color }: Search) =>
  [
    ...(year === undefined ? [] : [`year:${year}`]),
    ...(book ? ["type:book"] : []),
    ...(color === undefined ? [] : [`color:${color}`]),
    ...groups.map((group) => group.map(termText).join(" OR ")),
  ].join(" ");

const termCount = ({ groups }: Search) =>
  groups.reduce((sum, group) => sum + group.length, 0);

type Kind = "item" | "annotation" | "abstract";

interface Unit {
  readonly kind: Kind;
  readonly paper: LibraryPaper;
  readonly fields: readonly (readonly string[])[];
  readonly color: Color | null;
}

const unitsOf = (papers: readonly LibraryPaper[]): readonly Unit[] =>
  papers.flatMap((paper) => [
    { kind: "item", paper, fields: [paper.title], color: null } as const,
    ...(paper.abstract
      ? [
          {
            kind: "abstract",
            paper,
            fields: [paper.abstract],
            color: null,
          } as const,
        ]
      : []),
    ...paper.pdfs.flatMap(({ annotations }) =>
      annotations.map((annotation): Unit => ({
        kind: "annotation",
        paper,
        fields: [annotation.text, annotation.comment],
        color: annotation.color,
      })),
    ),
  ]);

const holds = ({ words }: Term, field: readonly string[]) =>
  field.some((_, start) =>
    words.every((word, place) => field[start + place] === word),
  );

const unitHolds = (term: Term, unit: Unit) =>
  unit.fields.some((field) => holds(term, field));

/** The true matches of a search: every term read, with no limit of an index. */
function truthOf(search: Search, units: readonly Unit[]) {
  const matched = units.filter(
    (unit) =>
      (search.color === undefined
        ? true
        : unit.kind === "annotation" && unit.color === search.color) &&
      (search.year === undefined || unit.paper.year === search.year) &&
      (!search.book || unit.paper.book) &&
      search.groups.every((group) =>
        group.every((term) => term.excluded)
          ? group.every((term) => !unitHolds(term, unit))
          : group.some((term) => !term.excluded && unitHolds(term, unit)),
      ),
  );
  const byPaper = Map.groupBy(matched, (unit) => unit.paper.key);
  return {
    papers: byPaper.size,
    matches: matched.length,
    ofPaper: (key: string) => byPaper.get(key)?.length ?? 0,
    ofKind: (kind: Kind) => matched.filter((unit) => unit.kind === kind).length,
  };
}

interface ShownCount {
  readonly what: string;
  readonly count: number;
  readonly plus: boolean;
  readonly truth: number;
}

const STATUS_PAPERS = regex("^(?<count>\\d[\\d,]*)(?<plus>\\+?) papers?", "u");
const STATUS_MATCHES = regex(
  ", (?<count>\\d[\\d,]*)(?<plus>\\+?) match(?:es)?$",
  "u",
);
const COUNT_ALONE = regex("^(?<count>\\d[\\d,]*)(?<plus>\\+?)$", "u");
const LEFT = regex("· (?<count>\\d[\\d,]*)(?<plus>\\+?) left$", "u");

interface Pattern {
  exec(text: string): {
    readonly groups: { readonly count: string; readonly plus: string };
  } | null;
}

/** Each count that the view shows for an answer, read from its text, with the true number. */
function shownCounts(
  shown: Shown,
  truth: ReturnType<typeof truthOf>,
): readonly ShownCount[] {
  const counts: ShownCount[] = [];
  const add = (
    text: string,
    pattern: Pattern,
    { what, truth: number }: { readonly what: string; readonly truth: number },
  ) => {
    const found = pattern.exec(text);
    if (found)
      counts.push({
        what: `${what}: ${text}`,
        count: Number(found.groups.count.replaceAll(",", "")),
        plus: found.groups.plus === "+",
        truth: number,
      });
  };
  const live = liveText({ _tag: "Answered", ask: shown.ask, shown }) ?? "";
  add(live, STATUS_PAPERS, { what: "status papers", truth: truth.papers });
  add(live, STATUS_MATCHES, { what: "status matches", truth: truth.matches });
  const mark = atLeast(shown);
  for (const paper of shown.papers) {
    const own = truth.ofPaper(paper.key);
    add(countText(paper.matchCount, mark), COUNT_ALONE, {
      what: `count of ${paper.key}`,
      truth: own,
    });
    const more = moreHits(paper);
    if (more)
      add(moreHitsText(more, mark), LEFT, {
        what: `more of ${paper.key}`,
        truth: own - paper.listed,
      });
  }
  for (const { kind, count, atLeast: plus } of kindCounts(shown))
    if (count !== null)
      counts.push({
        what: `kind row ${kind}`,
        count,
        plus,
        truth: truth.ofKind(kind),
      });
  return counts;
}

/** The searches that a review of the Search View read, as rows: 17 terms whose last one the index drops, and a window that the matches fill. */
const ABSENT = (count: number) =>
  Array.from({ length: count }, (_, at): Term => ({
    words: [`zqe${String.fromCharCode(97 + at)}x`],
    excluded: true,
  }));
const word = (text: string, excluded = false): Term => ({
  words: [text],
  excluded,
});
const ROWS: Readonly<Record<string, Search>> = {
  "a dropped - word": {
    groups: [
      [word("amber")],
      ...ABSENT(15).map((term) => [term]),
      [word("birch", true)],
    ],
  },
  "a dropped word that no paper has": {
    groups: [
      [word("amber")],
      ...ABSENT(15).map((term) => [term]),
      [word("zzqnothing")],
    ],
  },
  "the same with no drop": { groups: [[word("amber")], [word("birch", true)]] },
  window: { groups: [[word("amber")]] },
  "window, OR": { groups: [[word("amber"), word("birch")]] },
  "window, year": { groups: [[word("amber")]], year: 1990 },
  "window, type": { groups: [[word("amber")]], book: true },
  "window, color": { groups: [[word("amber")]], color: "red" },
  "a phrase of 18 words": {
    groups: [
      [
        {
          words: Array.from(
            { length: 18 },
            (_, at) => WORDS[at % WORDS.length]![0],
          ),
          excluded: false,
        },
      ],
    ],
  },
};

function longSearch(next: () => number): Search {
  const pick = <A>(from: readonly A[]) =>
    from[Math.floor(next() * from.length)]!;
  const vocabulary = WORDS.map(([text]) => text);
  const absent = () =>
    `zq${Array.from({ length: 3 }, () => String.fromCharCode(97 + Math.floor(next() * 26))).join("")}x`;
  const terms = 17 + Math.floor(next() * 8);
  const groups: Term[][] = [[word(pick(vocabulary))]];
  let count = 1;
  while (count < terms) {
    const roll = next();
    const group: Term[] =
      roll < 0.35
        ? [word(absent(), true)]
        : roll < 0.55
          ? [word(pick(vocabulary), true)]
          : roll < 0.75
            ? Array.from({ length: 2 + Math.floor(next() * 2) }, () =>
                word(next() < 0.8 ? pick(vocabulary) : absent()),
              )
            : roll < 0.92
              ? [word(pick(vocabulary))]
              : [
                  {
                    words: [pick(vocabulary), pick(vocabulary)],
                    excluded: false,
                  },
                ];
    groups.push(group);
    count += group.length;
  }
  return { groups, ...conditionOf(next) };
}

function shortSearch(next: () => number): Search {
  const pick = <A>(from: readonly A[]) =>
    from[Math.floor(next() * from.length)]!;
  const common = WORDS.slice(0, 5).map(([text]) => text);
  const groups: Term[][] = [
    next() < 0.3
      ? [word(pick(common)), word(pick(common))]
      : [word(pick(common))],
  ];
  if (next() < 0.3) groups.push([word(pick(common))]);
  if (next() < 0.3) groups.push([word(pick(common), true)]);
  return { groups, ...conditionOf(next) };
}

function conditionOf(next: () => number): Omit<Search, "groups"> {
  const roll = next();
  return roll < 0.1
    ? { year: 1990 + Math.floor(next() * 31) }
    : roll < 0.2
      ? { book: true }
      : roll < 0.3
        ? { color: (Object.keys(COLORS) as Color[])[Math.floor(next() * 4)]! }
        : {};
}

const next = random(SEED);
const LIBRARY = makeLibrary(next);
const UNITS = unitsOf(LIBRARY);
const SEED_SQL = seedOf(LIBRARY);
const LONG = Array.from({ length: LONG_SEARCHES }, () => longSearch(next));
const SHORT = Array.from({ length: SHORT_SEARCHES }, () => shortSearch(next));

class Reads extends Context.Service<Reads, ZoteroReadsClient>()(
  "zotlit/query-views/CountMarksReads",
) {}

const engine = (unitWindow?: number) =>
  Layer.effect(Reads)(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        Layer.merge(
          mobileWebApiSource(
            seededApi(SEED_SQL, { userID: 42, username: "reader" }),
          ),
          layerAbsentFileSystem,
        ),
      );
      const reads = yield* makeInProcessClient({
        snapshotRevision,
        itemSearch: layerFullTextItemSearch({ slipTerms: 8, unitWindow }),
        queryJobs: makeQueryJobRunner({ meter: {} }),
      }).pipe(Effect.provideContext(context));
      yield* unitsBuilt(reads);
      return reads;
    }),
  );

const viewJob = (view: QueryViewRequest): QueryTypedJob => ({
  command: QUERY_COMMAND,
  schema: false,
  view,
  id: "count-marks",
  vault: { name: "Research", path: "/vaults/research" },
  scope: MY_LIBRARY_SCOPE,
  attachmentPaths: { dataDir: "/zotero", baseAttachmentPath: null },
});

const answered = (reads: ZoteroReadsClient, search: Search) =>
  Effect.gen(function* () {
    const ask: Ask = { text: searchText(search), kinds: [], sort: "relevance" };
    const answer = yield* reads.ItemQuery({ job: viewJob(papersRequest(ask)) });
    if (answer.view?.kind !== "result")
      return yield* cannotFail("The view job answers with rows", answer);
    return readAnswer(ask, answer.view.result, null);
  });

const exact = (shown: Shown) =>
  (shown.search?.indexes ?? []).every(
    ({ state, cut }) => state._tag === "Ready" && !state.updating && !cut,
  );

/** Reads each search, and gives the counts with + above their true number, and the counts of an answer read whole that differ from it. */
const checked = (reads: ZoteroReadsClient, searches: readonly Search[]) =>
  Effect.gen(function* () {
    const above: ShownCount[] = [];
    const differ: ShownCount[] = [];
    let plus = 0;
    let exactly = 0;
    for (const search of searches) {
      const shown = yield* answered(reads, search);
      const named = shownCounts(shown, truthOf(search, UNITS)).map((count) => ({
        ...count,
        what: `${searchText(search)} | ${count.what}`,
      }));
      plus += named.filter((count) => count.plus).length;
      above.push(
        ...named.filter((count) => count.plus && count.count > count.truth),
      );
      if (!exact(shown)) continue;
      exactly += named.length;
      differ.push(
        ...named.filter((count) => count.plus || count.count !== count.truth),
      );
    }
    return { above, differ, plus, exactly };
  });

describe("the + of each count of the Search View", () => {
  layer(engine(), { timeout: 300_000 })(
    "with the window of the index",
    (it) => {
      it.effect(
        `gives no + to a number above the true one, for the rows of a review and ${LONG_SEARCHES} random searches of 17 and more terms`,
        () =>
          Effect.gen(function* () {
            const reads = yield* Effect.service(Reads);
            expect(LONG.every((search) => termCount(search) >= 17)).toBe(true);
            const { above, differ, exactly } = yield* checked(reads, [
              ...Object.values(ROWS),
              ...LONG,
            ]);
            expect({
              above: above.slice(0, 5),
              differ: differ.slice(0, 5),
              exactly: exactly > 0,
            }).toEqual({ above: [], differ: [], exactly: true });
          }),
        600_000,
      );
    },
  );

  layer(engine(CUT_WINDOW), { timeout: 300_000 })(
    "with a window that the matches fill",
    (it) => {
      it.effect(
        `gives + only to a number that the true one reaches, for the rows of a review, ${SHORT_SEARCHES} random searches and ${LONG_SEARCHES} of 17 and more terms`,
        () =>
          Effect.gen(function* () {
            const reads = yield* Effect.service(Reads);
            const { above, differ, plus, exactly } = yield* checked(reads, [
              ...Object.values(ROWS),
              ...SHORT,
              ...LONG,
            ]);
            expect({
              above: above.slice(0, 5),
              differ: differ.slice(0, 5),
              plus: plus > SHORT_SEARCHES,
              exactly: exactly > 0,
            }).toEqual({ above: [], differ: [], plus: true, exactly: true });
          }),
        600_000,
      );
    },
  );
});

/** What Zotero writes in one transaction when a person adds a word to the comment of half of the annotations. */
const ZOTERO_ADDS_AMBER = `begin;
  update itemAnnotations set comment = trim(comment || ' amber') where itemID % 2 = 0;
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
  update items set clientDateModified = '2002-01-01 00:00:00', synced = 0,
    clientVersion = (select clientVersion from libraries where libraryID = 1)
    where itemID in (select itemID from itemAnnotations where itemID % 2 = 0);
  commit`;

type Held = "Building" | "updating";

const isHeld = (held: Held, state: SearchIndexCoverage["state"]) =>
  held === "Building"
    ? state._tag === "Building"
    : state._tag === "Ready" && state.updating;

/** Reads each search while the build of the index is held, and gives the counts that its rule forbids: a + and a count of a kind, and while an index updates a total of the matches. */
const whileHeld = (
  reads: ZoteroReadsClient,
  searches: readonly Search[],
  held: Held,
) =>
  Effect.gen(function* () {
    let inState = 0;
    let cut = 0;
    const forbidden: string[] = [];
    for (const search of searches) {
      const shown = yield* answered(reads, search);
      const indexes = shown.search?.indexes ?? [];
      if (indexes.some(({ state }) => isHeld(held, state))) inState++;
      if (indexes.some((coverage) => coverage.cut)) cut++;
      for (const count of shownCounts(shown, truthOf(search, UNITS)))
        if (
          count.plus ||
          count.what.startsWith("kind row") ||
          (held === "updating" && count.what.startsWith("status matches"))
        )
          forbidden.push(`${searchText(search)} | ${count.what}`);
    }
    return {
      inState: inState === searches.length,
      cut: cut > 0,
      forbidden: forbidden.slice(0, 5),
    };
  });

const directory = mkdtempSync(join(tmpdir(), "zotlit-count-marks-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the counts of the Search View while the local index builds or updates${localIndexSkip}`,
  () => {
    it.effect(
      `give no + and no count of a kind while an index that the search read builds or updates, and no total of the matches while it updates, for the rows of a review and ${SHORT_SEARCHES} random searches`,
      () =>
        Effect.gen(function* () {
          const searches = [...Object.values(ROWS), ...SHORT];
          const config = localZoteroFile(directory, SEED_SQL);
          const building = yield* Effect.scoped(
            Effect.gen(function* () {
              const { hold, betweenSlices } = yield* makeHold;
              hold.on = true;
              const reads = yield* openLocal(config, {
                unitWindow: CUT_WINDOW,
                betweenSlices,
              });
              yield* Effect.addFinalizer(() => released(hold));
              yield* answered(reads, ROWS.window!);
              yield* Deferred.await(hold.held);
              return yield* whileHeld(reads, searches, "Building");
            }),
          );
          const updating = yield* Effect.scoped(
            Effect.gen(function* () {
              const { hold, betweenSlices } = yield* makeHold;
              const reads = yield* opened(config, {
                unitWindow: CUT_WINDOW,
                betweenSlices,
              });
              {
                using db = new DatabaseSync(config.databasePath);
                db.exec(ZOTERO_ADDS_AMBER);
              }
              hold.on = true;
              yield* Effect.addFinalizer(() => released(hold));
              yield* reads.Refresh();
              yield* Deferred.await(hold.held);
              return yield* whileHeld(reads, searches, "updating");
            }),
          );
          const held = { inState: true, cut: true, forbidden: [] };
          expect({ building, updating }).toEqual({
            building: held,
            updating: held,
          });
        }),
      300_000,
    );
  },
);
