import type { CitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";
import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { fakeCliHost } from "@zotlit/obsidian-kit/__fixtures__/cli-host.ts";
import { cliInput } from "@zotlit/obsidian-kit/worker/cli-input.ts";

import { registerCitationsCli } from "./register.ts";

import {
  annotationRows,
  annotationUri,
} from "#__fixtures__/citation-index/annotations.ts";
import { jsonAt } from "#__fixtures__/citation-index/json-at.ts";
import { effectTestParse } from "#__fixtures__/citation-index/parse-client.ts";
import { createCitationIndexHarness } from "#__fixtures__/citation-index/test-harness.ts";
import { inProcessParseClient } from "#core/citation-parse/in-process.ts";

function commands(h: CitationIndexHarness) {
  const cli = fakeCliHost();
  registerCitationsCli(cli.host, {
    vaultName: "Test",
    vaultDisk: { basePath: "/test" },
    citationIndex: h.index,
    readSource: Effect.succeed({
      kind: "file",
      id: "test",
      databasePath: "/test/zotero.sqlite",
    }),
  });
  return cli.command;
}

it.effect.each(["annotation-uses", "cited-by"])(
  "waits for an edited note before answering %s as complete",
  (command) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      const run = Effect.runPromiseWith(context);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let held = false;
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { "draft.md": `[](${annotationUri})` },
            {
              zoteroRows: annotationRows,
              settings: { "citation.annotation-citations": true },
              parseClient: {
                parse: effectTestParse(async (request, signal) => {
                  if (held) {
                    entered.resolve();
                    await release.promise;
                  }
                  return run(inProcessParseClient.parse(request), {
                    signal,
                  });
                }),
              },
            },
          ),
        ),
      );
      h.workspace.layoutReady();
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.whenIndexed),
      );
      const cli = commands(h);
      held = true;
      h.metadataCache.change(
        h.draft,
        `[](${annotationUri}) [](${annotationUri})`,
      );
      yield* Effect.promise(() => entered.promise);
      const fiber = yield* cli(`zotlit:${command}`)
        .handler(
          cliInput({
            key: command === "annotation-uses" ? "ANN23456" : "ABCD2345",
          }),
        )
        .pipe(Effect.forkChild);
      yield* TestClock.adjust(100);
      release.resolve();
      const fiberResult = yield* Fiber.join(fiber);
      const answer: unknown = JSON.parse(fiberResult);
      expect(jsonAt(answer, "coverage")).toBe("complete");
      expect(jsonAt(answer, "groups", 0, "occurrences")).toHaveLength(2);
    }),
);

it.effect(
  "keeps the captured annotation keys when a note changes during lookup",
  () =>
    Effect.gen(function* () {
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { "draft.md": `[](${annotationUri})` },
            {
              zoteroRows: annotationRows,
              settings: { "citation.annotation-citations": true },
            },
          ),
        ),
      );
      h.workspace.layoutReady();
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.whenIndexed),
      );
      const cli = commands(h);
      const held = h.db.holdLookup();
      const fiber = yield* cli("zotlit:cited-by")
        .handler(cliInput({ key: "ABCD2345" }))
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => held.entered);
      h.metadataCache.change(
        h.draft,
        `[](${annotationUri}) [](zotero://open/library/items/PDFNCKEY?annotation=ANNNCKEY)`,
      );
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.getFileScan(h.draft)),
      );
      held.release();
      const fiberResult = yield* Fiber.join(fiber);
      const answer: unknown = JSON.parse(fiberResult);
      expect(jsonAt(answer, "ok")).toBe(true);
      expect(jsonAt(answer, "groups", 0, "occurrences")).toHaveLength(1);
      const handler = yield* cli("zotlit:cited-by").handler(
        cliInput({
          key: "NCKEY234",
        }),
      );
      const next: unknown = JSON.parse(handler);
      expect(jsonAt(next, "groups", 0, "occurrences", 0, "raw")).toBe(
        "ANNNCKEY",
      );
    }),
);

it.effect(
  "captures References entries, omissions and source choices together",
  () =>
    Effect.gen(function* () {
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { "draft.md": `[](${annotationUri})` },
            {
              zoteroRows: annotationRows,
              settings: { "citation.annotation-citations": true },
            },
          ),
        ),
      );
      h.workspace.layoutReady();
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.whenIndexed),
      );
      const cli = commands(h);
      const held = h.db.holdLookup();
      const fiber = yield* cli("zotlit:references")
        .handler(cliInput({ file: "draft.md" }))
        .pipe(Effect.forkChild);
      yield* Effect.promise(() => held.entered);
      h.settingsBridge.runSync(
        h.settings.update({ "citation.annotation-citations": false }),
      );
      held.release();
      const fiberResult = yield* Fiber.join(fiber);
      const answer: unknown = JSON.parse(fiberResult);
      expect(jsonAt(answer, "entries")).toMatchObject([
        { kind: "resolved", key: "ABCD2345" },
      ]);
      expect(jsonAt(answer, "omittedSyntaxes")).toEqual([]);
      expect(jsonAt(answer, "syntaxes", "annotation")).toBe("included");
      const handler = yield* cli("zotlit:references").handler(
        cliInput({
          file: "draft.md",
        }),
      );
      const next: unknown = JSON.parse(handler);
      expect(jsonAt(next, "entries")).toEqual([]);
      expect(jsonAt(next, "omittedSyntaxes")).toEqual(["annotation"]);
      expect(jsonAt(next, "syntaxes", "annotation")).toBe("excluded");
    }),
);

it.effect(
  "reports incomplete coverage when a pending edit exceeds the bounded wait",
  () =>
    Effect.gen(function* () {
      const context = yield* Effect.context<never>();
      const run = Effect.runPromiseWith(context);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      let held = false;
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { "draft.md": "@doe2024" },
            {
              parseClient: {
                parse: effectTestParse(async (request, signal) => {
                  if (held) {
                    entered.resolve();
                    await release.promise;
                  }
                  return run(inProcessParseClient.parse(request), {
                    signal,
                  });
                }),
              },
            },
          ),
        ),
      );
      h.workspace.layoutReady();
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.whenIndexed),
      );
      held = true;
      h.metadataCache.change(h.draft, "@doe2024 @roe2025");
      yield* Effect.promise(() => entered.promise);
      const fiber = yield* commands(h)("zotlit:cited-by")
        .handler(cliInput({ key: "ABCD2345" }))
        .pipe(Effect.forkChild);
      yield* TestClock.adjust(5_001);
      const fiberResult = yield* Fiber.join(fiber);
      const answer: unknown = JSON.parse(fiberResult);
      release.resolve();
      expect(answer).toMatchObject({
        ok: false,
        coverage: "indexing",
        diagnostic: { code: "INDEX_NOT_READY" },
      });
    }),
);

it.effect.each(["references", "cited-by", "annotation-uses"])(
  "refreshes saved text before its metadata event for %s",
  (command) =>
    Effect.gen(function* () {
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { "draft.md": `[@doe2024] [](${annotationUri})` },
            {
              zoteroRows: annotationRows,
              settings: { "citation.annotation-citations": true },
            },
          ),
        ),
      );
      h.workspace.layoutReady();
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.whenIndexed),
      );
      h.vault.write(h.draft, "[@roe2025]");
      const handler = yield* commands(h)(`zotlit:${command}`).handler(
        cliInput(
          command === "references"
            ? { file: "draft.md" }
            : { key: command === "cited-by" ? "ABCD2345" : "ANN23456" },
        ),
      );
      const answer: unknown = JSON.parse(handler);
      expect(jsonAt(answer, "ok")).toBe(true);
      expect(jsonAt(answer, "coverage")).toBe("complete");
      expect(answer).toMatchObject(
        command === "references"
          ? { entries: [{ kind: "resolved", key: "ZZZ99999g7" }] }
          : { groups: [] },
      );
    }),
);

it.effect.each(["references", "cited-by", "annotation-uses"])(
  "bounds a stale saved scan refresh for %s",
  (command) =>
    Effect.gen(function* () {
      const h = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          createCitationIndexHarness(
            { "draft.md": `[@doe2024] [](${annotationUri})` },
            {
              zoteroRows: annotationRows,
              settings: { "citation.annotation-citations": true },
            },
          ),
        ),
      );
      h.workspace.layoutReady();
      yield* Effect.promise(() =>
        h.index.bridge.runPromise(h.index.whenIndexed),
      );
      h.vault.write(h.draft, "[@roe2025]");
      const release = h.vault.hold(h.draft.path);
      yield* Effect.addFinalizer(() => Effect.sync(release));
      const fiber = yield* commands(h)(`zotlit:${command}`)
        .handler(
          cliInput(
            command === "references"
              ? { file: "draft.md" }
              : { key: command === "cited-by" ? "ABCD2345" : "ANN23456" },
          ),
        )
        .pipe(Effect.forkChild);
      yield* TestClock.adjust(5_001);
      const fiberResult = yield* Fiber.join(fiber);
      expect(JSON.parse(fiberResult)).toMatchObject({
        ok: false,
        coverage: "indexing",
        diagnostic: { code: "INDEX_NOT_READY" },
      });
    }),
);
