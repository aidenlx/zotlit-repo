import { it } from "@effect/vitest";
import type { Duration } from "effect";
import {
  Clock,
  Context,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
} from "effect";
import { TestClock } from "effect/testing";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterAll, describe, expect, vi } from "vitest";

import { regex } from "@zotlit/config/regex";
import type { ZoteroDatabase } from "@zotlit/db";
import {
  fetchNoteSource,
  getAnnotationParentKeys,
  getAnnotationsByKey,
  getAttachmentByKey,
  getAttachmentsByKey,
  getIndexedItemIDsByCollection,
  getItemsByKey,
  getNoteByKey,
  getNoteItemIDsByCollection,
  getNotesByKey,
} from "@zotlit/db";
import { ItemQueryDatabase, readActivitySignals } from "@zotlit/db/item-query";
import { WAVE_SIZE } from "@zotlit/db/replica";
import { openParityPair, PARITY_USER } from "@zotlit/db/replica/parity-pair";
import {
  ANNOTATIONS,
  ATTACHMENTS,
  collectQuery,
  ITEMS,
} from "@zotlit/item-query";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import { seedCollectionTree } from "@zotlit/web-library/fake-zotero-api/seed";
import type { Item as WebApiItem } from "@zotlit/zotero-api";

import {
  FAKE_API_URL,
  fakeApiFetch,
  nodeWebApiSource,
} from "#__fixtures__/web-api.ts";
import { Connection } from "#worker/connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";

const epochMillis = (iso: string) =>
  DateTime.toEpochMillis(DateTime.makeUnsafe(iso));

const LIBRARY = hostLibrary();
const root = mkdtempSync(join(tmpdir(), "zotlit-replica-plans-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface Ran {
  readonly source: string;
  readonly phase: string;
  readonly plan: readonly PlanRow[];
}

interface PlanRow {
  readonly id: number;
  readonly parent: number;
  readonly detail: string;
}

const isPlanRow = (row: unknown): row is PlanRow =>
  typeof row === "object" &&
  row !== null &&
  "id" in row &&
  typeof row.id === "number" &&
  "parent" in row &&
  typeof row.parent === "number" &&
  "detail" in row &&
  typeof row.detail === "string";

const planRows = (rows: readonly unknown[]): PlanRow[] =>
  rows.filter(isPlanRow);

const SKIPPED =
  /^\s*(?:create|drop|pragma|begin|commit|rollback|savepoint|release|analyze|vacuum|explain|--)/iu;

function recordStatements() {
  const ran = new Map<string, Ran>();
  let phase = "first sync";
  let connection: DatabaseSync | undefined;
  const remember = (opened: DatabaseSync) => {
    connection = opened;
  };
  const enable = Object.getOwnPropertyDescriptor(
    DatabaseSync.prototype,
    "enableLoadExtension",
  )!.value as (this: DatabaseSync, enabled: boolean) => void;
  const hook = vi
    .spyOn(DatabaseSync.prototype, "enableLoadExtension")
    .mockImplementation(function (this: DatabaseSync, enabled) {
      enable.call(this, enabled);
      remember(this);
      const prepare = this.prepare.bind(this);
      this.prepare = (source: string) => {
        const statement: StatementSync = prepare(source);
        for (const method of ["all", "get", "run", "iterate"] as const) {
          const call = statement[method].bind(statement) as (
            ...args: unknown[]
          ) => never;
          statement[method] = ((...args: unknown[]) => {
            if (!SKIPPED.test(source) && !ran.has(`${phase}\n${source}`))
              ran.set(`${phase}\n${source}`, {
                source,
                phase,
                plan: planRows(
                  prepare(`explain query plan ${source}`).all(
                    ...(args as never[]),
                  ),
                ),
              });
            return call(...args);
          }) as never;
        }
        return statement;
      };
    });
  return {
    ran: () => [...ran.values()],
    phase: (next: string) => {
      phase = next;
    },
    connection: () => connection!,
    [Symbol.dispose]: () => hook.mockRestore(),
  };
}

const REPLICA_SOURCES = new URL("../../../db/src/replica/", import.meta.url);

function skipQuoted(text: string, at: number): number {
  const quote = text[at]!;
  let i = at + 1;
  while (text[i] !== quote) i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}

function readTemplate(
  text: string,
  at: number,
): { parts: string[]; values: string[]; end: number } {
  const parts = [""];
  const values: string[] = [];
  let i = at;
  while (text[i] !== "`") {
    if (text[i] === "$" && text[i + 1] === "{") {
      let depth = 1;
      i += 2;
      const start = i;
      while (depth > 0) {
        const c = text[i]!;
        if (c === "`") i = readTemplate(text, i + 1).end;
        else if (c === '"' || c === "'") i = skipQuoted(text, i);
        else {
          if (c === "{") depth++;
          if (c === "}") depth--;
          i++;
        }
      }
      values.push(text.slice(start, i - 1).trim());
      parts.push("");
    } else {
      const step = text[i] === "\\" ? 2 : 1;
      parts[parts.length - 1] += text.slice(i, i + step);
      i += step;
    }
  }
  return { parts, values, end: i + 1 };
}

function jsonStatements(): string[][] {
  const read = (name: string) =>
    readFileSync(new URL(name, REPLICA_SOURCES), "utf8");
  const files = readdirSync(new URL("sql/", REPLICA_SOURCES))
    .filter((name) => name.endsWith(".sql"))
    .map((name) =>
      read(`sql/${name}`)
        .replace(/^(?:--.*\n)+/u, "")
        .trim(),
    )
    .filter((text) => text.includes("json_each("))
    .map((text) => text.split(/:\w+/u));
  const tagged = readdirSync(REPLICA_SOURCES)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .flatMap((name) => {
      const text = read(name);
      const found: ReturnType<typeof readTemplate>[] = [];
      for (
        let at = text.indexOf("sql`");
        at >= 0;
        at = text.indexOf("sql`", at + 1)
      )
        found.push(readTemplate(text, at + 4));
      return found
        .filter(
          ({ parts, values }) =>
            parts.join("").includes("json_each(") ||
            values.some((value) => value.includes("list(")),
        )
        .map(({ parts }) => parts);
    });
  return [...files, ...tagged];
}

function ranWith(source: string, parts: readonly string[]) {
  let at = 0;
  for (const part of parts) {
    const found = source.indexOf(part, at);
    if (found < 0) return false;
    at = found + part.length;
  }
  return true;
}

const CHILD_TABLES = new Set([
  "itemAnnotations",
  "itemAttachments",
  "itemNotes",
  "collectionItems",
]);
const SCANNED = regex("^SCAN (?<name>\\w+)", "u");
const ALIAS = regex("(?<table>\\w+) as (?<alias>\\w+)", "gu");

function scansChildTable(detail: string, source: string): boolean {
  const name = SCANNED.exec(detail)?.groups.name;
  if (name === undefined) return false;
  const aliases = new Map(
    [...source.matchAll(ALIAS)].flatMap(({ groups }) =>
      groups ? [[groups.alias, groups.table] as const] : [],
    ),
  );
  return CHILD_TABLES.has(aliases.get(name) ?? name);
}

function callKeyedReaders(
  db: ZoteroDatabase,
  user: {
    items: readonly WebApiItem[];
    collections: readonly { key: string }[];
  },
  reading: (reader: string) => void = () => {},
) {
  const keysOf = (itemType: string) =>
    user.items
      .filter((item) => item.data.itemType === itemType)
      .map((item) => item.key);
  const annotations = keysOf("annotation");
  const attachments = keysOf("attachment");
  const notes = keysOf("note");
  reading("getAnnotationsByKey");
  getAnnotationsByKey(db, annotations, 1);
  reading("getAnnotationParentKeys");
  getAnnotationParentKeys(db, annotations, 1);
  reading("getAttachmentsByKey");
  getAttachmentsByKey(db, 1, attachments);
  reading("getAttachmentByKey");
  getAttachmentByKey(db, attachments[0]!, 1);
  reading("getNotesByKey");
  getNotesByKey(db, 1, notes);
  reading("getNoteByKey");
  getNoteByKey(db, notes[0]!, { libraryID: 1 });
  for (const { key } of user.collections) {
    reading("getIndexedItemIDsByCollection");
    getIndexedItemIDsByCollection(db, { libraryID: 1, collectionKey: key });
    reading("getNoteItemIDsByCollection");
    getNoteItemIDsByCollection(db, { libraryID: 1, collectionKey: key });
  }
}

const INDEX_USE = regex("USING (?:COVERING )?INDEX (?<index>\\w+)", "u");

const named = (detail: string) => INDEX_USE.exec(detail)?.groups.index;

describe.skipIf(LIBRARY === null)("the statement plans of the replica", () => {
  it.effect(
    "names each index of the file in the plan of a writer or reader statement, opens at most one sorter in a statement of the first sync, runs and reads each JSON batch in the outer loop, seeks the version manifest and the read times, and keeps no TEMP table after a sync",
    () =>
      Effect.gen(function* () {
        using recorder = recordStatements();
        using pair = openParityPair();
        const api = new FakeZoteroApi({
          ...PARITY_USER,
          baseUrl: FAKE_API_URL,
        });
        api.loadLibraries(pair.records);
        seedCollectionTree(api.user, { width: WAVE_SIZE });
        api.user.putItem({ key: "FUTR2TYP", itemType: "hologram" });
        api.user.putItem(
          {
            key: "FILE2PDF",
            itemType: "attachment",
            linkMode: "imported_file",
            contentType: "application/pdf",
            filename: "paper.pdf",
            md5: "0123456789abcdef0123456789abcdef",
            mtime: 1700000000000,
          },
          {},
          { file: { size: 1000 } },
        );
        api.user.putItem({
          key: "WAIT2PNT",
          itemType: "note",
          parentItem: "ABSENT01",
          note: "<p>Waits for its parent</p>",
        });
        api.user.putCollection({
          key: "CYCL2ONE",
          name: "Cycle one",
          parentCollection: "CYCL2TWO",
          relations: {},
        });
        api.user.putCollection({
          key: "CYCL2TWO",
          name: "Cycle two",
          parentCollection: "CYCL2ONE",
          relations: {},
        });
        api.user.putCollection({
          key: "WAIT2COL",
          name: "Waits for its parent",
          parentCollection: "ABSENT02",
          relations: {},
        });
        const group = pair.records.find((record) => record.group !== null)!;
        api.groups.get(group.group!.id)!.putItem(
          { key: "MEMB2ADD", itemType: "book", title: "Added by a member" },
          {
            createdByUser: {
              id: 1000001,
              username: "member",
              name: "Group Member",
              links: {},
            },
          },
        );
        const user = pair.records.find((record) => record.group === null)!;
        const children = new Set(
          user.items
            .filter(
              (item) =>
                typeof item.data.parentItem === "string" &&
                item.data.parentItem !== "",
            )
            .map((item) => item.key),
        );
        const [, , , rewritten, dropped] = user.items.filter(
          (item) =>
            item.data.parentItem === undefined ||
            item.data.parentItem === false ||
            item.data.parentItem === "",
        );
        const served = fakeApiFetch(api);
        let changedDuringSync = false;
        const fetch: typeof served = (url, init) => {
          const keys =
            new URL(String(url)).searchParams.get("itemKey")?.split(",") ?? [];
          if (!changedDuringSync && keys.some((key) => children.has(key))) {
            changedDuringSync = true;
            api.user.updateItem(rewritten!.key, {
              title: "Changed during sync",
            });
            api.user.deleteItem(dropped!.key);
            api.user.deleteCollection(user.collections[1]!.key);
          }
          return served(url, init);
        };
        const key = newApiKey();
        api.addKey(key, READ_ALL_ACCESS);
        const context = yield* Layer.build(
          Layer.provideMerge(
            layerFullTextItemSearch({
              slipTerms: 8,
              newestPaths: { sparse: 0, window: 50, budget: 1_000_000 },
            }),
            nodeWebApiSource(
              { api, key, fetch },
              {
                directory: mkdtempSync(join(root, "replica-")),
                searchTokenizer: { library: LIBRARY!, version: 1 },
              },
            ),
          ),
        );
        const connection = Context.get(context, Connection);
        const search = Context.get(context, ItemSearch);
        const clock = yield* Clock.Clock;
        const virtualSleep = clock.sleep.bind(clock);
        const restarting = yield* Deferred.make<Duration.Duration>();
        using sleeps = vi
          .spyOn(clock, "sleep")
          .mockImplementation((duration) =>
            Effect.andThen(
              Deferred.succeed(restarting, duration),
              virtualSleep(duration),
            ),
          );
        const firstSync = yield* Effect.forkChild(connection.refresh);
        const restartDelay = yield* Deferred.await(restarting);
        yield* TestClock.adjust(restartDelay);
        yield* Fiber.join(firstSync);
        expect(sleeps).toHaveBeenCalledOnce();
        const temps = () =>
          recorder
            .connection()
            .prepare("select name from sqlite_temp_schema where type = 'table'")
            .all();
        expect(temps()).toEqual([]);

        expect(changedDuringSync).toBe(true);

        recorder.phase("later sync");
        const [parent, edited, removed] = user.items.filter(
          (item) =>
            item.data.parentItem === undefined ||
            item.data.parentItem === false ||
            item.data.parentItem === "",
        );
        const child = user.items.find(
          (item) =>
            typeof item.data.parentItem === "string" &&
            item.data.parentItem !== "" &&
            item.data.itemType === "note",
        )!;
        api.user.updateItem(edited!.key, {
          title: "Edited for the plans",
          tags: [],
          creators: [],
        });
        api.user.updateItem(child.key, { parentItem: parent!.key });
        api.user.deleteItem(removed!.key);
        api.user.deleteCollection(user.collections[0]!.key);
        api.user.putSetting("lastRead_g4815_PDF2GRUP", 1700000200);
        yield* connection.refresh;
        expect(temps()).toEqual([]);

        recorder.phase("readers");
        const db = yield* Effect.scoped(connection.borrow);
        const service = { client: db, budgetBytes: 32 * 1024 ** 2 };
        const libraries = [{ libraryID: 1, groupID: null, name: null }];
        for (const [kind, filter] of [
          [ITEMS, undefined],
          [ITEMS, 'title == "Edited for the plans"'],
          [ITEMS, 'tags.includes("history")'],
          [ANNOTATIONS, undefined],
          [ATTACHMENTS, undefined],
        ] as const)
          yield* Effect.ignore(
            collectQuery(kind, {
              libraries,
              fields:
                kind === ITEMS
                  ? ["title", "lastActivity", "lastActivitySource"]
                  : ["title"],
              limit: 50,
              ...(filter && { filter }),
            }).pipe(Effect.provideService(ItemQueryDatabase, service)),
          );
        yield* collectQuery(ITEMS, {
          libraries,
          fields: ["title", "lastActivity", "lastActivitySource"],
          sort: [{ field: "lastActivity", direction: "desc" }],
          limit: 5,
          uses: {
            [parent!.key]: epochMillis("2050-01-01T00:00:00Z"),
            ABSNT234: 0,
          },
        }).pipe(
          Effect.provideService(ItemQueryDatabase, {
            ...service,
            recentRows: true,
          }),
        );
        for (const query of ["", "a", "study", edited!.key, "@"])
          yield* Effect.ignore(
            search.search({ libraryIDs: [1], query, limit: 10 }),
          );
        for (const item of getItemsByKey(db, [parent!.key], {
          libraryID: 1,
        }))
          fetchNoteSource(db, item, { username: null });
        callKeyedReaders(db, user);

        const plans = recorder.ran().map((statement) => ({
          statement,
          plan: statement.plan,
        }));
        const used = new Set(
          plans.flatMap(({ plan }) =>
            plan.flatMap((row) => named(row.detail) ?? []),
          ),
        );
        const indexes = recorder
          .connection()
          .prepare(
            "select name from sqlite_schema where type = 'index' and sql is not null order by name",
          )
          .all()
          .map((row) => String(row.name));
        expect(indexes.filter((index) => !used.has(index))).toEqual([]);
        const sorters = plans.filter(
          ({ statement, plan }) =>
            statement.phase === "first sync" &&
            plan.filter((row) => row.detail.startsWith("USE TEMP B-TREE"))
              .length > 1,
        );
        expect(sorters.map(({ statement }) => statement.source)).toEqual([]);
        const inner = plans.filter(
          ({ statement, plan }) =>
            statement.phase !== "readers" &&
            statement.source.includes("json_each(") &&
            plan.some((row, at) => {
              if (!row.detail.includes("VIRTUAL TABLE")) return false;
              return plan
                .slice(0, at)
                .some(
                  (before) =>
                    before.parent === row.parent &&
                    /^(?:SCAN|SEARCH) /u.test(before.detail),
                );
            }),
        );
        expect(inner.map(({ statement }) => statement.source)).toEqual([]);
        const synced = plans.filter(
          ({ statement }) => statement.phase !== "readers",
        );
        const texts = jsonStatements().map((parts) => parts.join("${…}"));
        expect(
          texts.filter((text, at) => texts.indexOf(text) !== at),
          "each JSON statement of the replica has a text of its own",
        ).toEqual([]);
        const unreached = jsonStatements().filter(
          (parts) =>
            !synced.some(({ statement }) => ranWith(statement.source, parts)),
        );
        expect(
          unreached.map((parts) => parts.join("${…}")),
          "each JSON statement of the replica runs in a sync of the fixture",
        ).toEqual([]);
        const manifestPages = plans.filter(({ statement }) =>
          statement.source.includes("order by r.rank, r.key"),
        );
        expect(manifestPages.length).toBeGreaterThanOrEqual(2);
        for (const { statement, plan } of manifestPages) {
          expect(
            plan.map((row) => row.detail),
            statement.source,
          ).not.toContainEqual(expect.stringMatching(/^USE TEMP B-TREE/u));
          expect(
            plan.map((row) => row.detail),
            statement.source,
          ).toContainEqual(
            expect.stringMatching(
              /^SEARCH r USING PRIMARY KEY \(libraryType=\? AND remoteID=\? AND objectType=\?/u,
            ),
          );
        }
        const staged = [
          [
            "select a.parentItemID, a.lastRead * 1000 from itemAttachments as a not indexed",
            ["SCAN a"],
          ],
          [
            "from itemNotes indexed by itemNotes_parentItemID",
            [
              expect.stringMatching(
                /^(?:SCAN|SEARCH) itemNotes USING COVERING INDEX itemNotes_parentItemID/u,
              ),
              "USE TEMP B-TREE FOR ORDER BY",
              "SCAN r",
              "SEARCH n USING INTEGER PRIMARY KEY (rowid=?)",
            ],
          ],
          [
            "from itemAnnotations indexed by itemAnnotations_parentItemID",
            [
              "SCAN itemAnnotations USING COVERING INDEX itemAnnotations_parentItemID",
              "USE TEMP B-TREE FOR ORDER BY",
              "SCAN r",
              "SEARCH n USING INTEGER PRIMARY KEY (rowid=?)",
            ],
          ],
          [
            "from replicaBuildHolders group by attachmentID",
            [
              "SCAN replicaBuildHolders",
              "USE TEMP B-TREE FOR GROUP BY",
              "SCAN y",
              "SEARCH a USING INTEGER PRIMARY KEY (rowid=?)",
            ],
          ],
          [
            "from replicaBuildActivity group by parentItemID",
            [
              "SCAN replicaBuildActivity",
              "USE TEMP B-TREE FOR GROUP BY",
              "SCAN x",
              "SEARCH itemIndexItems USING INTEGER PRIMARY KEY (rowid=?)",
            ],
          ],
        ] as const;
        for (const [text, steps] of staged) {
          const found = plans.filter(
            ({ statement }) =>
              statement.phase === "first sync" &&
              statement.source.includes(text),
          );
          expect(found, text).toHaveLength(1);
          const details = found[0]!.plan
            .map((row) => row.detail)
            .filter(
              (detail) =>
                !/^(?:CORRELATED SCALAR SUBQUERY|CO-ROUTINE|MATERIALIZE|SEARCH d )/u.test(
                  detail,
                ),
            );
          expect(details, text).toEqual(steps);
        }
        const fetchedMarks = plans.filter(({ statement }) =>
          statement.source.includes("set fetched = version"),
        );
        expect(fetchedMarks.length).toBeGreaterThanOrEqual(1);
        for (const { statement, plan } of fetchedMarks)
          expect(
            plan.map((row) => row.detail),
            statement.source,
          ).toContainEqual(
            expect.stringMatching(
              /^SEARCH (?:temp\.)?replicaVersionManifest USING INDEX replicaVersionManifestKey \(libraryType=\? AND remoteID=\? AND objectType=\? AND key=\?\)/u,
            ),
          );
        const readTimes = plans.filter(
          ({ statement }) =>
            statement.phase === "later sync" &&
            /update itemAttachments set lastRead|cross join groups as g on g\.groupID/u.test(
              statement.source,
            ),
        );
        expect(readTimes).toHaveLength(2);
        for (const { statement, plan } of readTimes)
          expect(
            plan.filter(
              (row) =>
                row.detail.startsWith("SCAN") &&
                !row.detail.includes("VIRTUAL TABLE"),
            ),
            statement.source,
          ).toEqual([]);
        const keyed = plans.filter(
          ({ statement }) => statement.phase === "readers",
        );
        expect(keyed.length).toBeGreaterThanOrEqual(9);
        expect(
          keyed.flatMap(({ statement, plan }) =>
            plan
              .filter(
                (row) =>
                  scansChildTable(row.detail, statement.source) ||
                  row.detail.includes("AUTOMATIC"),
              )
              .map((row) => `${row.detail} in ${statement.source}`),
          ),
        ).toEqual([]);
        const signals = keyed.filter(({ statement }) =>
          statement.source.includes(
            "cross join items as i on i.itemID = p.value",
          ),
        );
        expect(signals).toHaveLength(1);
        for (const { statement, plan } of signals) {
          const details = plan.map((row) => row.detail);
          expect(details[0], statement.source).toMatch(/VIRTUAL TABLE/u);
          expect(
            details.filter(
              (detail) =>
                detail.startsWith("SCAN") && !detail.includes("VIRTUAL TABLE"),
            ),
            statement.source,
          ).toEqual([]);
          expect(details, statement.source).not.toContainEqual(
            expect.stringMatching(/^USE TEMP B-TREE/u),
          );
        }
        const recent = (text: string) => {
          const found = keyed.filter(({ statement }) =>
            statement.source.replaceAll(/\s+/gu, " ").startsWith(text),
          );
          expect(found, text).toHaveLength(1);
          return found[0]!.plan.map((row) => row.detail);
        };
        const top = recent(
          "select itemID, libraryID, key, activity from itemIndexItems where",
        );
        expect(top[0]).toBe(
          "SCAN itemIndexItems USING COVERING INDEX itemIndexActivity",
        );
        expect(top).not.toContainEqual(
          expect.stringMatching(/^USE TEMP B-TREE/u),
        );
        expect(
          recent(
            "select d.itemID, d.libraryID, d.key, d.activity from json_each(",
          ),
        ).toEqual([
          expect.stringMatching(/^SCAN j VIRTUAL TABLE/u),
          "SEARCH d USING INDEX itemIndexItemKeys (key=?)",
        ]);
        const counted = recent("select count(*) as rows from itemIndexItems");
        expect(counted[0]).toBe(
          "SCAN itemIndexItems USING COVERING INDEX itemIndexActivity",
        );
        expect(counted).not.toContainEqual(
          expect.stringMatching(/^USE TEMP B-TREE/u),
        );
        const local: { reader: string; sql: string; args: unknown[] }[] = [];
        let reader = "";
        const all = Object.getOwnPropertyDescriptor(
          StatementSync.prototype,
          "all",
        )!.value as StatementSync["all"];
        const spy = vi
          .spyOn(StatementSync.prototype, "all")
          .mockImplementation(function (
            this: StatementSync,
            ...args: Parameters<StatementSync["all"]>
          ) {
            local.push({ reader, sql: this.sourceSQL, args });
            return all.apply(this, args);
          });
        try {
          callKeyedReaders(pair.desktop.db, user, (next) => {
            reader = next;
          });
          reader = "readActivitySignals";
          yield* readActivitySignals(
            pair.desktop.db
              .all<{ itemID: number }>("select itemID from items limit 250")
              .map((row) => Number(row.itemID)),
          ).pipe(
            Effect.provideService(ItemQueryDatabase, {
              client: pair.desktop.db,
            }),
          );
        } finally {
          spy.mockRestore();
        }
        expect(new Set(local.map((statement) => statement.reader))).toEqual(
          new Set([
            "getAnnotationsByKey",
            "getAnnotationParentKeys",
            "getAttachmentsByKey",
            "getAttachmentByKey",
            "getNotesByKey",
            "getNoteByKey",
            "getIndexedItemIDsByCollection",
            "getNoteItemIDsByCollection",
            "readActivitySignals",
          ]),
        );
        expect(
          local.flatMap(({ sql, args }) =>
            planRows(
              pair.desktop.sqlite
                .prepare(`explain query plan ${sql}`)
                .all(...(args as never[])),
            )
              .filter((row) => scansChildTable(row.detail, sql))
              .map((row) => `${row.detail} in ${sql}`),
          ),
        ).toEqual([]);
      }).pipe(Effect.scoped),
    60_000,
  );
});
