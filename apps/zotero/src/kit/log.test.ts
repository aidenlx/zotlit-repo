import { Effect, ManagedRuntime } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";

import { withLogCategory } from "@zotlit/shared/logging";

import { getLogger, layerZoteroLog } from "./log.ts";

let written: [text: string, level: number | undefined][];

beforeEach(() => {
  written = [];
  (globalThis as { Zotero?: unknown }).Zotero = {
    debug(text: string, level?: number) {
      written.push([text, level]);
    },
  };
});

afterEach(() => {
  delete (globalThis as { Zotero?: unknown }).Zotero;
});

it("writes a record of plain code to Zotero after the dispose of the runtime", async () => {
  const runtime = ManagedRuntime.make(layerZoteroLog);
  await runtime.context();
  await runtime.dispose();

  getLogger(["zotlit", "zotero", "notify"]).info("notify torn down");

  expect(written).toEqual([
    [
      expect.stringMatching(/ \[INF\] zotlit·zotero·notify: notify torn down$/),
      3,
    ],
  ]);
});

it("writes an Effect record as one line of text, with its template filled", async () => {
  const runtime = ManagedRuntime.make(layerZoteroLog);
  await runtime.runPromise(
    Effect.logInfo("wal checkpoint {mode} done").pipe(
      Effect.annotateLogs({ mode: "TRUNCATE" }),
      withLogCategory("notify", "freshness"),
    ),
  );
  await runtime.dispose();

  expect(written).toEqual([
    [
      expect.stringMatching(
        /^\d\d:\d\d:\d\d\.\d{3} \[INF\] zotlit·zotero·notify·freshness: wal checkpoint "TRUNCATE" done \{"mode":"TRUNCATE"\}$/,
      ),
      3,
    ],
  ]);
});
