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

import {
  READS_OF_A_CHANGING_LIBRARY,
  readEveryRow,
  readFilterValues,
  readQueryView,
  readSkippedNotes,
} from "./atoms.ts";

import { QueryService } from "#obsidian/item-query/service.ts";

function row(indexedKey: string, title: string): QueryViewRow {
  return { indexedKey, values: { title } };
}

function result(
  rows: readonly QueryViewRow[],
  part?: {
    matched: number;
    more?: false;
    state?: string | { from: string; to: string };
  },
): QueryViewOutcome {
  const more = part !== undefined && part.more !== false;
  const state = part?.state ?? "1:1:0";
  return {
    kind: "result",
    result: {
      libraries: [{ type: "personal" }],
      query: { filter: null, fields: [], sort: [], limit: null },
      returnedCount: rows.length,
      matchedCount: part?.matched ?? rows.length,
      truncated: more,
      ...(more && { overflowed: true }),
      libraryState:
        typeof state === "string" ? { from: state, to: state } : state,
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
  const readSkipped = (
    skipped: Parameters<typeof readSkippedNotes>[0],
    pass: Parameters<typeof readSkippedNotes>[1] = null,
  ) =>
    Effect.runPromise(
      readSkippedNotes(skipped, pass).pipe(Effect.provide(layer)),
    );
  return { read, readEvery, readSkipped, run };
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

  it("reads each part once when the library does not change", async () => {
    const { readEvery, run } = harness([
      result(rows.slice(0, 1), { matched: 4 }),
      result(rows.slice(1, 3), { matched: 4 }),
      result(rows.slice(3), { matched: 4, more: false }),
    ]);

    expect(await readEvery(request, null)).toMatchObject({
      _tag: "Success",
      success: rows,
    });
    expect(run.mock.calls.map(([sent]) => sent.rowsFrom)).toEqual([0, 1, 3]);
  });

  const renamed = [rows[0]!, rows[2]!, rows[3]!, rows[1]!];

  it("reads again from the first part when a sync renames a paper between two parts, though the count stays the same", async () => {
    const { readEvery, run } = harness([
      result(rows.slice(0, 3), { matched: 4, state: "1:1:10" }),
      result(rows.slice(1, 2), { matched: 4, more: false, state: "1:1:11" }),
      result(renamed.slice(0, 3), { matched: 4, state: "1:1:11" }),
      result(renamed.slice(3), { matched: 4, more: false, state: "1:1:11" }),
    ]);

    expect(await readEvery(request, null)).toMatchObject({
      _tag: "Success",
      success: renamed,
    });
    expect(run.mock.calls.map(([sent]) => sent.rowsFrom)).toEqual([0, 3, 0, 3]);
  });

  it("reads again from the first part when a sync deletes one paper and adds another between two parts", async () => {
    const added = row("ITEMEEEE", "Added in Zotero");
    const after = [rows[0]!, rows[2]!, rows[3]!, added];
    const { readEvery } = harness([
      result(rows.slice(0, 3), { matched: 4, state: "1:1:10" }),
      result([added], { matched: 4, more: false, state: "1:1:12" }),
      result(after.slice(0, 3), { matched: 4, state: "1:1:12" }),
      result(after.slice(3), { matched: 4, more: false, state: "1:1:12" }),
    ]);

    expect(await readEvery(request, null)).toMatchObject({
      _tag: "Success",
      success: after,
    });
  });

  it.each([0, 1, 2])(
    "reads again from the first part when the library changes during part %i of three",
    async (during) => {
      const parts = [rows.slice(0, 2), rows.slice(2, 3), rows.slice(3)];
      const read = (moved: number | null) =>
        parts.map((part, at) =>
          result(part, {
            matched: 4,
            ...(at === parts.length - 1 && { more: false }),
            state:
              at === moved
                ? { from: "1:1:10", to: "1:1:11" }
                : moved === null
                  ? "1:1:11"
                  : "1:1:10",
          }),
        );
      const { readEvery, run } = harness([
        ...read(during).slice(0, during + 1),
        ...read(null),
      ]);

      expect(await readEvery(request, null)).toMatchObject({
        _tag: "Success",
        success: rows,
      });
      expect(run).toHaveBeenCalledTimes(during + 1 + parts.length);
    },
  );

  it("tells that it could not read every row when the library changes at each try, and stops trying", async () => {
    const tries = Array.from(
      { length: READS_OF_A_CHANGING_LIBRARY },
      (_, at) => [
        result(rows.slice(0, 3), { matched: 4, state: `1:1:${2 * at}` }),
        result(rows.slice(3), {
          matched: 4,
          more: false,
          state: `1:1:${2 * at + 1}`,
        }),
      ],
    ).flat();
    const { readEvery, run } = harness([...tries, result(rows)]);

    expect(await readEvery(request, null)).toMatchObject({
      _tag: "Failure",
      failure: { _tag: "QueryRowsUnread", reason: "changed" },
    });
    expect(run).toHaveBeenCalledTimes(2 * READS_OF_A_CHANGING_LIBRARY);
  });

  it("names the states of a row pass from its read of the keys to its read of the rows", async () => {
    const { read } = harness([
      result(rows, { matched: 4, more: false, state: "1:1:10" }),
      result(rows.slice(0, 2), { matched: 4, more: false, state: "1:1:11" }),
    ]);
    const outcome = await read(
      { ...request, rowsFrom: 0 },
      { key: "every", keeps: () => true },
    );

    expect(outcome).toMatchObject({
      kind: "result",
      result: { libraryState: { from: "1:1:10", to: "1:1:11" } },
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

describe("the skipped notes of a view", () => {
  const note = (itemKey: string) => ({
    itemKey,
    property: "status",
    type: "number" as const,
  });
  const skipped = {
    request: { from: "items" as const, fields: [], limit: null, rowsFrom: 0 },
    notes: [note("ITEMAAAA"), note("ITEMBBBB")],
  };

  it("are only those that the rest of the view keeps", async () => {
    const { readSkipped } = harness([result([row("ITEMBBBB", "")])]);
    expect(await readSkipped(skipped)).toEqual([note("ITEMBBBB")]);
  });

  it("are found by the Item of each Annotation, in every part of the rows", async () => {
    const annotation = (indexedKey: string, itemIndexedKey: string) => ({
      ...row(indexedKey, ""),
      itemIndexedKey,
    });
    const { readSkipped } = harness([
      result([annotation("ANNOTAAA", "ITEMAAAA")], { matched: 2 }),
      result([annotation("ANNOTBBB", "ITEMBBBB")], { matched: 2, more: false }),
    ]);
    expect(
      await readSkipped({
        ...skipped,
        request: { ...skipped.request, from: "annotations" },
      }),
    ).toEqual(skipped.notes);
  });

  it("leave out a note that the host does not show", async () => {
    const { readSkipped } = harness([
      result([row("ITEMAAAA", ""), row("ITEMBBBB", "")]),
      result([row("ITEMAAAA", "")]),
    ]);
    expect(
      await readSkipped(skipped, {
        key: "noted",
        keeps: (key) => key === "ITEMAAAA",
      }),
    ).toEqual([note("ITEMAAAA")]);
  });

  it("need no read where no note was skipped", async () => {
    const { readSkipped, run } = harness([]);
    expect(await readSkipped(null)).toEqual([]);
    expect(run).not.toHaveBeenCalled();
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
