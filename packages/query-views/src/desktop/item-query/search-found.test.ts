import type { QueryViewRequest } from "#worker/item-query/query-view.ts";
import type { QueryTypedJob } from "#worker/item-query/worker-protocol.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import type { Scope } from "effect";
import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vitest";

import { createFixtureSchema } from "@zotlit/db-testing";
import type { QuerySearch, SearchKind } from "@zotlit/item-query";
import { SEARCH_KINDS } from "@zotlit/item-query";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { parseSearch } from "@zotlit/shared/search-string";
import { FIXTURE_LIBRARY } from "@zotlit/zotero-reads/__fixtures__/full-text-search.ts";
import { fileConfig } from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { unitLibrarySeed } from "@zotlit/zotero-reads/__fixtures__/unit-library.ts";
import { MY_LIBRARY_SCOPE } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type {
  FileReadsConfig,
  SearchIndexState,
  ZoteroReadsClient,
} from "@zotlit/zotero-reads/contract/rpc.ts";
import type { LocalItemSearchOptions } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { layerLocalItemSearch } from "@zotlit/zotero-reads/desktop/local-search.ts";
import { snapshotRevision } from "@zotlit/zotero-reads/desktop/snapshot-revision.ts";
import { layerSource } from "@zotlit/zotero-reads/desktop/source.ts";
import { makeInProcessClient } from "@zotlit/zotero-reads/worker/in-process.ts";

import { QUERY_COMMAND } from "#worker/item-query/contract.ts";
import { makeQueryJobRunner } from "#worker/item-query/job.ts";

const WORDS = [
  "acacia",
  "bramble",
  "cypress",
  "dogwood",
  "eucalypt",
  "foxglove",
  "gorse",
  "hawthorn",
  "iris",
  "juniper",
  "kudzu",
  "larch",
  "mistletoe",
  "nettle",
  "oleander",
  "privet",
  "quince",
  "rowan",
  "sorrel",
  "tamarisk",
];

/** The words of each text of a unit, and the number of units of each kind that hold it. */
const TEXTS: readonly {
  readonly words: readonly string[];
  readonly units: number;
}[] = [
  { words: WORDS, units: 2 },
  {
    words: [...WORDS.slice(0, 16), "umbel", "vetch", "wisteria", "yarrow"],
    units: 1,
  },
  { words: [...WORDS.slice(0, 4), "zinnia", "aster"], units: 2 },
  { words: WORDS.slice(0, 17).toReversed(), units: 1 },
];

const HERBS = Array.from({ length: 400 }, (_, place) => 3000 + place);

const HERB_PAPERS = Array.from({ length: 400 }, (_, place) => 2000 + place);

/** Papers after the herb papers, so that the build of the item index has more to write when it has written the herb papers. */
const LATER_PAPERS = Array.from({ length: 320 }, (_, place) => 2400 + place);

const PAPERS = [
  ...HERB_PAPERS.map((itemID) => ({ itemID, title: `basil ${itemID}` })),
  ...LATER_PAPERS.map((itemID) => ({ itemID, title: `fallow ${itemID}` })),
];

const KEY_CHARACTERS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const keyOf = (prefix: string, index: number) =>
  `${prefix}${Array.from({ length: 8 - prefix.length }, (_, place) => KEY_CHARACTERS[Math.floor(index / KEY_CHARACTERS.length ** place) % KEY_CHARACTERS.length]).join("")}`;

const TITLE_FIELD = 10;
const ABSTRACT_FIELD = 20;
const ANNOTATION = 4;
const NOTE = 5;
const PDF_OF_PAPER_1 = 101;
const ADDED = "'2001-01-01 00:00:00'";
const RECTS = `'00000|000000|00000', '{"pageIndex":0,"rects":[[0,0,1,1]]}'`;

const UNITS = SEARCH_KINDS.flatMap((kind) =>
  TEXTS.flatMap(({ words, units }) =>
    Array.from({ length: units }, () => ({ kind, words })),
  ),
).map((unit, index) => ({
  ...unit,
  itemID: 1000 + index,
  key: keyOf("FD", index),
  text: unit.words.join(" "),
}));

const SEED = `${unitLibrarySeed()}
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    ${UNITS.map(({ kind, itemID, key }) => `(${itemID}, ${kind === "annotation" ? ANNOTATION : kind === "note" ? NOTE : 1}, ${ADDED}, ${ADDED}, 1, '${key}')`).join(",\n    ")},
    ${HERBS.map((itemID) => `(${itemID}, ${ANNOTATION}, ${ADDED}, ${ADDED}, 1, '${keyOf("HB", itemID)}')`).join(",\n    ")},
    ${PAPERS.map(({ itemID }) => `(${itemID}, 1, ${ADDED}, ${ADDED}, 1, '${keyOf("PP", itemID)}')`).join(",\n    ")};
  insert into itemDataValues (valueID, value) values
    ${UNITS.filter(({ kind }) => kind === "item" || kind === "abstract")
      .map(({ itemID, text }) => `(${itemID + 20000}, '${text}')`)
      .join(",\n    ")},
    ${PAPERS.map(({ itemID, title }) => `(${itemID + 20000}, '${title}')`).join(",\n    ")};
  insert into itemData (itemID, fieldID, valueID) values
    ${UNITS.filter(({ kind }) => kind === "item" || kind === "abstract")
      .map(
        ({ kind, itemID }) =>
          `(${itemID}, ${kind === "item" ? TITLE_FIELD : ABSTRACT_FIELD}, ${itemID + 20000})`,
      )
      .join(",\n    ")},
    ${PAPERS.map(({ itemID }) => `(${itemID}, ${TITLE_FIELD}, ${itemID + 20000})`).join(",\n    ")};
  insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, sortIndex, position) values
    ${UNITS.filter(({ kind }) => kind === "annotation")
      .map(
        ({ itemID, text }) =>
          `(${itemID}, ${PDF_OF_PAPER_1}, 1, '${text}', '', '#ffd400', ${RECTS})`,
      )
      .join(",\n    ")},
    ${HERBS.map((itemID) => `(${itemID}, ${PDF_OF_PAPER_1}, 1, '', 'basil ${itemID}', '#ffd400', ${RECTS})`).join(",\n    ")};
  insert into itemNotes (itemID, parentItemID, note, title) values
    ${UNITS.filter(({ kind }) => kind === "note")
      .map(
        ({ itemID, text }) =>
          `(${itemID}, 1, '<div data-schema-version="9"><p>${text}</p></div>', '')`,
      )
      .join(",\n    ")};`;

/** What Zotero writes in one transaction when a person makes the change to the items. */
const zoteroEdit = (change: string, itemIDs: readonly number[]) => `begin;
  ${change};
  update libraries set clientVersion = clientVersion + 1 where libraryID = 1;
  update items set clientDateModified = '2002-01-01 00:00:00', synced = 0,
    clientVersion = (select clientVersion from libraries where libraryID = 1)
    where itemID between ${itemIDs[0]} and ${itemIDs.at(-1)};
  commit`;

const THYME_COMMENTS = zoteroEdit(
  `update itemAnnotations set comment = 'thyme ' || itemID where itemID >= ${HERBS[0]}`,
  HERBS,
);

const THYME_TITLES = zoteroEdit(
  `insert into itemDataValues (valueID, value) values
    ${HERB_PAPERS.map((itemID) => `(${itemID + 30000}, 'thyme ${itemID}')`).join(",\n    ")};
  update itemData set valueID = itemID + 30000
    where fieldID = ${TITLE_FIELD} and itemID between ${HERB_PAPERS[0]} and ${HERB_PAPERS.at(-1)}`,
  HERB_PAPERS,
);

/** The word of the herbs of each kind: the comments of the herb annotations and the titles of the herb papers. */
type Herbs = Readonly<Record<"annotation" | "item", "basil" | "thyme">>;

const BASIL: Herbs = { annotation: "basil", item: "basil" };

/** The number of units of the kind that hold the search, from the words of the seed, with no limit of the index. */
function truth(search: string, kind: SearchKind, herbs: Herbs) {
  const terms = parseSearch(search, []).terms.flat();
  const last = terms.findLastIndex((term) => !term.excluded);
  const holds = (words: readonly string[], text: string, prefix: boolean) => {
    const tokens = text.toLowerCase().split(/\s+/);
    const at = (word: string | undefined, token: string, place: number) =>
      word !== undefined &&
      (prefix && place === tokens.length - 1 && token.length >= 5
        ? word.startsWith(token)
        : word === token);
    return words.some((_, start) =>
      tokens.every((token, place) => at(words[start + place], token, place)),
    );
  };
  const units = [
    ...UNITS.filter((unit) => unit.kind === kind).map(({ words }) => words),
    ...(kind === "annotation"
      ? HERBS.map((itemID) => [herbs.annotation, String(itemID)])
      : []),
    ...(kind === "item"
      ? [
          ...HERB_PAPERS.map((itemID) => [herbs.item, String(itemID)]),
          ...LATER_PAPERS.map((itemID) => ["fallow", String(itemID)]),
        ]
      : []),
  ];
  return units.filter((words) =>
    terms.every(
      (term, place) =>
        holds(words, term.text, place === last && !term.quoted) !==
        term.excluded,
    ),
  ).length;
}

const directory = mkdtempSync(join(tmpdir(), "zotlit-search-found-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const skip =
  FIXTURE_LIBRARY === null
    ? ` (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "";

function localFile(): FileReadsConfig {
  const databasePath = join(
    mkdtempSync(join(directory, "zotero-")),
    "zotero.sqlite",
  );
  using db = new DatabaseSync(databasePath);
  createFixtureSchema(db);
  db.exec(SEED);
  return {
    ...fileConfig(databasePath, null),
    searchIndex: {
      library: FIXTURE_LIBRARY!,
      version: 1,
      path: join(databasePath, "..", "search.sqlite"),
    },
  };
}

const openLocal = (
  config: FileReadsConfig,
  options: LocalItemSearchOptions = {},
): Effect.Effect<ZoteroReadsClient, never, Scope.Scope> =>
  Effect.gen(function* () {
    const services = yield* Layer.build(
      layerSource({ initial: config }).pipe(
        Layer.provideMerge(NodeFileSystem.layer),
      ),
    );
    return yield* makeInProcessClient({
      snapshotRevision,
      itemSearch: layerLocalItemSearch(config, options),
      queryJobs: makeQueryJobRunner({ meter: {} }),
    }).pipe(Effect.provideContext(services));
  });

const indexIs = (
  reads: ZoteroReadsClient,
  wanted: (state: SearchIndexState) => boolean,
) =>
  Effect.gen(function* () {
    const subscribed = yield* Deferred.make<void>();
    const reached = yield* reads.Changes().pipe(
      Stream.tap(() => Deferred.succeed(subscribed, undefined)),
      Stream.filter(
        (event) => event._tag === "search-index" && wanted(event.state),
      ),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Deferred.await(subscribed);
    const now = yield* reads.SearchIndexStatus();
    if (wanted(now)) return yield* Fiber.interrupt(reached);
    yield* Fiber.join(reached);
  });

const isReady = (state: SearchIndexState) =>
  state._tag === "Ready" && !state.updating;

interface Hold {
  on: boolean;
  held: Deferred.Deferred<void>;
  release: Deferred.Deferred<void>;
}

const makeHold = Effect.gen(function* () {
  const hold: Hold = {
    on: false,
    held: yield* Deferred.make<void>(),
    release: yield* Deferred.make<void>(),
  };
  return {
    hold,
    betweenSlices: Effect.suspend(() =>
      hold.on
        ? Effect.andThen(
            Deferred.succeed(hold.held, undefined),
            Deferred.await(hold.release),
          )
        : Effect.yieldNow,
    ),
  };
});

const released = (hold: Hold) =>
  Effect.suspend(() => {
    hold.on = false;
    return Deferred.succeed(hold.release, undefined);
  });

/** Holds the index at its next slice; a slice that it holds now stays held. */
const rearmed = (hold: Hold) =>
  Effect.gen(function* () {
    hold.held = yield* Deferred.make<void>();
    hold.release = yield* Deferred.make<void>();
  });

/** Lets the index write slice after slice, and keeps it held at the first slice after which it has reached the state. */
const heldWhen = <E>(hold: Hold, reached: Effect.Effect<boolean, E>) =>
  Effect.gen(function* () {
    yield* Deferred.await(hold.held);
    while (!(yield* reached)) {
      const release = hold.release;
      yield* rearmed(hold);
      yield* Deferred.succeed(release, undefined);
      yield* Deferred.await(hold.held);
    }
  });

const opened = (
  config: FileReadsConfig,
  options: LocalItemSearchOptions = {},
) =>
  Effect.gen(function* () {
    const reads = yield* openLocal(config, options);
    yield* searched(reads, P4);
    yield* indexIs(reads, isReady);
    return reads;
  });

const building = (unitWindow?: number) =>
  Effect.gen(function* () {
    const { hold, betweenSlices } = yield* makeHold;
    hold.on = true;
    const reads = yield* openLocal(localFile(), {
      unitWindow,
      betweenSlices,
    });
    yield* Effect.addFinalizer(() => released(hold));
    yield* searched(reads, P4);
    yield* Deferred.await(hold.held);
    return reads;
  });

const viewJob = (view: QueryViewRequest): QueryTypedJob => ({
  command: QUERY_COMMAND,
  schema: false,
  view,
  id: "search-found",
  vault: { name: "Research", path: "/vaults/research" },
  scope: MY_LIBRARY_SCOPE,
  attachmentPaths: { dataDir: "/zotero", baseAttachmentPath: null },
});

const answered = (
  reads: ZoteroReadsClient,
  view: Pick<QueryViewRequest, "from" | "search" | "searchKinds">,
) =>
  Effect.flatMap(
    reads.ItemQuery({ job: viewJob({ fields: [], limit: null, ...view }) }),
    (answer) =>
      answer.view?.kind === "result" && answer.view.result.search
        ? Effect.succeed({
            matchedCount: answer.view.result.matchedCount,
            search: answer.view.result.search,
          })
        : cannotFail("The view job answers with a search", answer),
  );

const searched = (
  reads: ZoteroReadsClient,
  search: string,
  searchKinds?: readonly SearchKind[],
) =>
  Effect.map(
    answered(reads, {
      from: "items",
      search,
      ...(searchKinds && { searchKinds }),
    }),
    (result) => result.search,
  );

const herbsWritten = (
  reads: ZoteroReadsClient,
  view: Pick<QueryViewRequest, "from" | "searchKinds">,
  herbs: readonly number[],
) =>
  Effect.map(
    answered(reads, { ...view, search: "basil" }),
    ({ matchedCount, search }) =>
      matchedCount === herbs.length &&
      search.indexes.every(({ state }) => state._tag === "Building"),
  );

const coverage = (search: QuerySearch) =>
  search.indexes
    .map(
      ({ index, state, cut, ...flags }) =>
        `${index} ${state._tag}${state._tag === "Ready" && state.updating ? " updating" : ""}${cut ? " cut" : ""}${Object.keys(
          flags,
        )
          .map((flag) => ` ${flag}`)
          .join("")}`,
    )
    .join(", ");

/** What a reader takes from the count of the kind, against the true number. */
function reading(search: QuerySearch, kind: SearchKind, truth: number) {
  const found = search.found?.[kind];
  if (found === undefined) return `${truth} no count`;
  const { count, atLeast } = found;
  if (atLeast)
    return count <= truth
      ? `${truth} at least`
      : `${truth} wrong: ${count} as at least`;
  return count === truth
    ? `${truth} exact`
    : `${truth} wrong: ${count} as exact`;
}

const P4 = `"${WORDS.slice(0, 4).join(" ")}"`;
const P16 = `"${WORDS.slice(0, 16).join(" ")}"`;
const P19 = `"${WORDS.slice(0, 19).join(" ")}"`;
const W17 = WORDS.slice(0, 17).join(" ");

const READY_ROWS = [
  "Ready, not cut",
  "a phrase of 19 words",
  "a phrase of 16 words",
  "17 words",
];

const ROWS: Readonly<Record<string, string>> = {
  "Ready, not cut": P4,
  "cut: more matches than the window": P4,
  Building: P4,
  "Building and cut": P4,
  Unavailable: P4,
  "a phrase of 19 words": P19,
  "a phrase of 19 words, Building and cut": P19,
  "a phrase of 16 words": P16,
  "17 words": W17,
  "Ready and updating": "thyme",
  "units Building, and Zotero changed the comments": "basil",
  "items Building, and Zotero changed the titles": "basil",
};

describe.skipIf(FIXTURE_LIBRARY === null)(
  `the count of each kind of a search on the local Zotero database${skip}`,
  () => {
    it.effect(
      "gives the count of a kind only when its index is Ready and not updating, and says when the true number can be more",
      () =>
        Effect.gen(function* () {
          const table = new Map<string, unknown>();
          const measure = (
            reads: ZoteroReadsClient,
            rows: readonly string[],
            herbs: Herbs = BASIL,
          ) =>
            Effect.forEach(
              rows,
              (row) =>
                Effect.gen(function* () {
                  const search = ROWS[row]!;
                  const all = yield* searched(reads, search);
                  const alone = yield* Effect.forEach(
                    SEARCH_KINDS,
                    (kind) =>
                      Effect.map(
                        searched(reads, search, [kind]),
                        (one) =>
                          [
                            kind,
                            reading(one, kind, truth(search, kind, herbs)),
                          ] as const,
                      ),
                    { concurrency: 1 },
                  );
                  table.set(row, {
                    row,
                    indexes: coverage(all),
                    all: Object.fromEntries(
                      SEARCH_KINDS.map((kind) => [
                        kind,
                        reading(all, kind, truth(search, kind, herbs)),
                      ]),
                    ),
                    alone: Object.fromEntries(alone),
                  });
                }),
              { concurrency: 1 },
            );
          const config = localFile();
          yield* Effect.scoped(
            Effect.gen(function* () {
              const { hold, betweenSlices } = yield* makeHold;
              const reads = yield* opened(config, { betweenSlices });
              yield* measure(reads, READY_ROWS);
              {
                using db = new DatabaseSync(config.databasePath);
                db.exec(THYME_COMMENTS);
              }
              hold.on = true;
              yield* reads.Refresh();
              yield* Deferred.await(hold.held);
              yield* measure(reads, ["Ready and updating"], {
                annotation: "thyme",
                item: "basil",
              });
              yield* released(hold);
              yield* indexIs(reads, isReady);
            }),
          );
          yield* Effect.scoped(
            Effect.flatMap(opened(config, { unitWindow: 2 }), (reads) =>
              measure(reads, ["cut: more matches than the window"]),
            ),
          );
          yield* Effect.scoped(
            Effect.flatMap(
              openLocal({ ...config, searchIndex: null }),
              (reads) => measure(reads, ["Unavailable"]),
            ),
          );
          yield* Effect.scoped(
            Effect.flatMap(building(), (reads) => measure(reads, ["Building"])),
          );
          yield* Effect.scoped(
            Effect.flatMap(building(2), (reads) =>
              measure(reads, [
                "Building and cut",
                "a phrase of 19 words, Building and cut",
              ]),
            ),
          );
          yield* Effect.forEach(
            [
              {
                row: "units Building, and Zotero changed the comments",
                built: { from: "annotations" },
                herbs: HERBS,
                change: THYME_COMMENTS,
                changed: { annotation: "thyme", item: "basil" },
              },
              {
                row: "items Building, and Zotero changed the titles",
                built: { from: "items", searchKinds: ["item"] },
                herbs: HERB_PAPERS,
                change: THYME_TITLES,
                changed: { annotation: "basil", item: "thyme" },
              },
            ] as const,
            ({ row, built, herbs, change, changed }) =>
              Effect.scoped(
                Effect.gen(function* () {
                  const { hold, betweenSlices } = yield* makeHold;
                  hold.on = true;
                  const changing = localFile();
                  const reads = yield* openLocal(changing, { betweenSlices });
                  yield* Effect.addFinalizer(() => released(hold));
                  yield* searched(reads, P4);
                  yield* heldWhen(hold, herbsWritten(reads, built, herbs));
                  {
                    using db = new DatabaseSync(changing.databasePath);
                    db.exec(change);
                  }
                  yield* rearmed(hold);
                  yield* reads.Refresh();
                  yield* Deferred.await(hold.held);
                  yield* measure(reads, [row], changed);
                }),
              ),
            { concurrency: 1, discard: true },
          );

          const same = (cell: string) => ({
            item: cell,
            annotation: cell,
            note: cell,
            abstract: cell,
          });
          const row = (
            name: string,
            indexes: string,
            cells: Readonly<Record<(typeof SEARCH_KINDS)[number], string>>,
          ) => ({ row: name, indexes, all: cells, alone: cells });
          expect(Object.keys(ROWS).map((name) => table.get(name))).toEqual([
            row("Ready, not cut", "items Ready, units Ready", same("5 exact")),
            row(
              "cut: more matches than the window",
              "items Ready cut, units Ready cut",
              same("5 at least"),
            ),
            row(
              "Building",
              "items Building, units Building",
              same("5 no count"),
            ),
            row(
              "Building and cut",
              "items Building cut, units Building",
              same("5 no count"),
            ),
            row(
              "Unavailable",
              "items Unavailable, units Unavailable",
              same("5 no count"),
            ),
            row(
              "a phrase of 19 words",
              "items Ready cut longPhrase, units Ready cut longPhrase",
              same("2 no count"),
            ),
            row(
              "a phrase of 19 words, Building and cut",
              "items Building cut longPhrase, units Building cut longPhrase",
              same("2 no count"),
            ),
            row(
              "a phrase of 16 words",
              "items Ready, units Ready",
              same("3 exact"),
            ),
            row(
              "17 words",
              "items Ready cut droppedTerms, units Ready cut droppedTerms",
              same("3 no count"),
            ),
            row(
              "Ready and updating",
              "items Ready updating, units Ready updating",
              {
                item: "0 no count",
                annotation: "400 no count",
                note: "0 no count",
                abstract: "0 no count",
              },
            ),
            row(
              "units Building, and Zotero changed the comments",
              "items Ready updating, units Building",
              {
                item: "400 no count",
                annotation: "0 no count",
                note: "0 no count",
                abstract: "0 no count",
              },
            ),
            row(
              "items Building, and Zotero changed the titles",
              "items Building, units Building",
              {
                item: "0 no count",
                annotation: "400 no count",
                note: "0 no count",
                abstract: "0 no count",
              },
            ),
          ]);
        }),
      240_000,
    );
  },
);
