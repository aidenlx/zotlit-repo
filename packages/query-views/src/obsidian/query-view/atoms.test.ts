import type {
  QueryViewOutcome,
  QueryViewRequest,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import { it as effectIt } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { describe, expect, it, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ResolvedLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { readEveryRow, readFilterValues, readQueryView } from "./atoms.ts";

import { QueryService } from "#obsidian/item-query/service.ts";

function row(indexedKey: string, title: string): QueryViewRow {
  return { indexedKey, values: { title } };
}

function result(
  rows: readonly QueryViewRow[],
  part?: { matched: number; more?: false },
): QueryViewOutcome {
  const more = part !== undefined && part.more !== false;
  return {
    kind: "result",
    result: {
      libraries: [{ type: "personal" }],
      query: { filter: null, fields: [], sort: [], limit: null },
      returnedCount: rows.length,
      matchedCount: part?.matched ?? rows.length,
      truncated: more,
      ...(more && { overflowed: true }),
      warnings: [],
      rows,
    },
  };
}

function harness(answers: QueryViewOutcome[]) {
  const run = vi.fn((_request: QueryViewRequest) =>
    Effect.succeed(answers.shift() ?? result([])),
  );
  const layer = Layer.mock(QueryService, { run });
  const read = (
    request: QueryViewRequest,
    pass: { key: string; keeps(indexedKey: string): boolean } | null,
  ) =>
    Effect.runPromise(readQueryView(request, pass).pipe(Effect.provide(layer)));
  const readEvery = (
    request: QueryViewRequest,
    pass: { key: string; keeps(indexedKey: string): boolean } | null,
  ) =>
    Effect.runPromise(
      Effect.result(readEveryRow(request, pass).pipe(Effect.provide(layer))),
    );
  return { read, readEvery, run };
}

describe("readQueryView", () => {
  it("reads the matching keys first, then reads the kept page in its original order", async () => {
    const rows = [
      row("ITEMAAAA", "Ten simple rules"),
      row("ITEMBBBB", "Reading at scale"),
      row("ITEMCCCC", "Close reading"),
      row("ITEMDDDD", "Distant reading"),
    ];
    const { read, run } = harness([result(rows), result([rows[2]!, rows[0]!])]);
    const outcome = await read(
      { from: "items", fields: ["title"], limit: 2 },
      {
        key: "noted",
        keeps: (key) => key !== "ITEMBBBB",
      },
    );

    expect(run.mock.calls[0]![0]).toMatchObject({ fields: [], limit: null });
    expect(run.mock.calls[1]![0]).toMatchObject({
      fields: ["title"],
      filter: '["ITEMAAAA","ITEMCCCC"].contains(indexedKey)',
      limit: null,
    });
    expect(outcome).toMatchObject({
      kind: "result",
      result: {
        returnedCount: 2,
        matchedCount: 3,
        truncated: true,
        rows: [{ indexedKey: "ITEMAAAA" }, { indexedKey: "ITEMCCCC" }],
      },
    });
  });

  it("answers no rows without a second read where the host keeps no key", async () => {
    const { read, run } = harness([result([row("ITEMAAAA", "Rules")])]);
    const outcome = await read(
      { from: "items", fields: ["title"], limit: null },
      { key: "none", keeps: () => false },
    );

    expect(run).toHaveBeenCalledTimes(1);
    expect(outcome).toMatchObject({
      kind: "result",
      result: {
        returnedCount: 0,
        matchedCount: 0,
        truncated: false,
        rows: [],
      },
    });
  });

  it("runs the request directly where the host has no row pass", async () => {
    const answer = result([row("ITEMAAAA", "Rules")]);
    const { read, run } = harness([answer]);
    const request = { from: "items" as const, fields: ["title"], limit: 2 };

    expect(await read(request, null)).toBe(answer);
    expect(run).toHaveBeenCalledExactlyOnceWith(request);
  });
});

describe("a view of more rows than fit at once", () => {
  const rows = ["ITEMAAAA", "ITEMBBBB", "ITEMCCCC", "ITEMDDDD"].map((key) =>
    row(key, key),
  );
  const request = {
    from: "items" as const,
    fields: ["title"],
    limit: null,
    rowsFrom: 0,
  };

  it("reads every row in parts, each from the row after the last", async () => {
    const { readEvery, run } = harness([
      result(rows.slice(0, 3), { matched: 4 }),
      result(rows.slice(3), { matched: 4, more: false }),
    ]);
    const every = await readEvery(request, null);

    expect(run.mock.calls.map(([sent]) => sent.rowsFrom)).toEqual([0, 3]);
    expect(every).toMatchObject({ _tag: "Success", success: rows });
  });

  it("stops when the count changes between two parts, instead of joining rows of two results", async () => {
    const { readEvery } = harness([
      result(rows.slice(0, 3), { matched: 4 }),
      result(rows.slice(3, 4), { matched: 5 }),
    ]);

    expect(await readEvery(request, null)).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "QueryRowsUnread", reason: "changed" },
    });
  });

  it("counts the rows that a row pass got back when they did not all fit", async () => {
    const { read, run } = harness([
      result(rows),
      result(rows.slice(0, 2), { matched: 4 }),
    ]);
    const outcome = await read(request, {
      key: "every",
      keeps: () => true,
    });

    expect(run.mock.calls[0]![0]).not.toHaveProperty("rowsFrom");
    expect(run.mock.calls[1]![0]).toMatchObject({ rowsFrom: 0 });
    expect(outcome).toMatchObject({
      kind: "result",
      result: {
        returnedCount: 2,
        matchedCount: 4,
        truncated: true,
        overflowed: true,
        rows: rows.slice(0, 2),
      },
    });
  });

  it("reads the rest of a row pass from the key after the last row", async () => {
    const { read, run } = harness([result(rows), result(rows.slice(2))]);
    const outcome = await read(
      { ...request, rowsFrom: 2 },
      { key: "every", keeps: () => true },
    );

    expect(run.mock.calls[1]![0].filter).toBe(
      '["ITEMCCCC","ITEMDDDD"].contains(indexedKey)',
    );
    expect(outcome).toMatchObject({
      kind: "result",
      result: { returnedCount: 2, matchedCount: 4, truncated: false },
    });
  });
});

describe("readFilterValues", () => {
  effectIt.effect(
    "combines and sorts the Tags, Collections and names of the selected Libraries",
    () => {
      const current: ResolvedLibraryScope = {
        mode: "selected",
        invalid: false,
        available: [
          { selector: { type: "personal" }, libraryID: 1, name: null },
          {
            selector: { type: "group", groupID: 4815 },
            libraryID: 2,
            name: "Lab",
          },
        ],
        unavailable: [],
      };
      const reads = stubService<ZoteroReadsApi>("Reads", {
        TagNames: (({ libraryID }: { libraryID?: number }) =>
          Effect.succeed(
            libraryID === 1 ? ["method", "figure"] : ["group", "method"],
          )) as ZoteroReadsApi["TagNames"],
        CollectionPaths: (() =>
          Effect.succeed([
            ["Thesis", "Methods"],
          ])) as ZoteroReadsApi["CollectionPaths"],
      });
      const layer = Layer.mergeAll(
        Layer.mock(LibraryScope, {
          current: Effect.succeed(current),
        }),
        Layer.mock(ZoteroReads, {
          reads,
          snapshot: Effect.succeed(reads),
        }),
      );

      return Effect.gen(function* () {
        const readFilterValuesResult = yield* readFilterValues.pipe(
          Effect.provide(layer),
        );
        expect(readFilterValuesResult).toEqual({
          tags: ["figure", "group", "method"],
          collections: ["Thesis/Methods"],
          libraries: [
            { id: "personal", name: null },
            { id: "group:4815", name: "Lab" },
          ],
        });
      });
    },
  );
});
