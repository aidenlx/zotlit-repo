import { it } from "@effect/vitest";
import { regex } from "arkregex";
import { Context, Effect, Layer } from "effect";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StatementSync } from "node:sqlite";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, vi } from "vitest";

import { fetchNoteSource, getItemsByKey } from "@zotlit/db";
import { ItemQueryDatabase } from "@zotlit/db/item-query";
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

import {
  FAKE_API_URL,
  fakeApiFetch,
  nodeWebApiSource,
} from "#__fixtures__/web-api.ts";
import { Connection } from "#worker/connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";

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

const SKIPPED =
  /^\s*(create|drop|pragma|begin|commit|rollback|savepoint|release|analyze|vacuum|explain|--)/iu;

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
                plan: prepare(`explain query plan ${source}`).all(
                  ...(args as never[]),
                ) as unknown as PlanRow[],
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

const INDEX_USE = regex("USING (?:COVERING )?INDEX (?<index>\\w+)", "u");

const named = (detail: string) => INDEX_USE.exec(detail)?.groups.index;

describe.skipIf(LIBRARY === null)("the statement plans of the replica", () => {
  it.effect(
    "names each index of the file in the plan of a writer or reader statement, opens at most one sorter in a statement of the first sync, reads each JSON batch in the outer loop, seeks the version manifest and the read times, and keeps no TEMP table after a sync",
    () =>
      Effect.gen(function* () {
        using recorder = recordStatements();
        using pair = openParityPair();
        const api = new FakeZoteroApi({
          ...PARITY_USER,
          baseUrl: FAKE_API_URL,
        });
        api.loadLibraries(pair.records);
        const key = newApiKey();
        api.addKey(key, READ_ALL_ACCESS);
        const context = yield* Layer.build(
          Layer.provideMerge(
            layerFullTextItemSearch({ slipTerms: 8 }),
            nodeWebApiSource(
              { api, key, fetch: fakeApiFetch(api) },
              {
                directory: mkdtempSync(join(root, "replica-")),
                searchTokenizer: { library: LIBRARY!, version: 1 },
              },
            ),
          ),
        );
        const connection = Context.get(context, Connection);
        const search = Context.get(context, ItemSearch);
        yield* connection.refresh;
        const temps = () =>
          recorder
            .connection()
            .prepare("select name from sqlite_temp_schema where type = 'table'")
            .all();
        expect(temps()).toEqual([]);

        recorder.phase("later sync");
        const user = pair.records.find((record) => record.group === null)!;
        const [parent, edited, removed] = user.items.filter(
          (item) => !item.data.parentItem,
        );
        const child = user.items.find(
          (item) => item.data.parentItem && item.data.itemType === "note",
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
              fields: ["title"],
              limit: 50,
              ...(filter && { filter }),
            }).pipe(Effect.provideService(ItemQueryDatabase, service)),
          );
        for (const query of ["", "a", "study", edited!.key, "@"])
          yield* Effect.ignore(
            search.search({ libraryIDs: [1], query, limit: 10 }),
          );
        for (const item of getItemsByKey(db, [parent!.key], {
          libraryID: 1,
        }))
          fetchNoteSource(db, item, { username: null });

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
                    /^(SCAN|SEARCH) /u.test(before.detail),
                );
            }),
        );
        expect(inner.map(({ statement }) => statement.source)).toEqual([]);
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
      }).pipe(Effect.scoped),
    60_000,
  );
});
