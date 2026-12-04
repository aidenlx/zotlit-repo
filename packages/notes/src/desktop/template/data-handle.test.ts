import { it } from "@effect/vitest";
import { Context, Effect, Exit, Layer, Scope } from "effect";
import { expect } from "vitest";

import { openTestBridge } from "@zotlit/plugin-kernel/__fixtures__/effect-bridge.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import {
  layerZoteroReads,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { bindTemplateData } from "./data-handle.ts";

import { serviceStubs } from "#__fixtures__/service-stubs.ts";
import { defaults } from "#__fixtures__/settings.ts";

const SEED = `
  insert into version (schema, version) values ('userdata', 129);
  insert into libraries (libraryID, type, version, clientVersion)
    values (1, 'user', 1, 1);
`;

function handle(
  reads: Context.Context<ZoteroReads>,
  bridge?: Pick<EffectBridge, "runPromise">,
) {
  const runs = { count: 0 };
  const runPromise: EffectBridge["runPromise"] =
    bridge?.runPromise ??
    ((effect) => {
      runs.count += 1;
      return Effect.runPromise(effect);
    });
  const settingsReads = { count: 0 };
  const templateData = bindTemplateData(
    { runPromise },
    serviceStubs(
      reads,
      Context.make(
        PluginSettings,
        stubService<PluginSettings["Service"]>("PluginSettings", {
          current: Effect.sync(() => {
            settingsReads.count += 1;
            return defaults;
          }),
        }),
      ),
      Context.make(
        NoteIndex,
        stubService<NoteIndex["Service"]>("NoteIndex", {
          whenIndexed: Effect.void,
        }),
      ),
    ),
  );
  return { templateData, runs, settingsReads };
}

const memoryReads = Layer.build(
  layerZoteroReads(inProcessClient(layerRcRef(memoryOpener(() => SEED).open))),
);

it.effect(
  "loads through the bridge, reading the given settings in place of the plugin's",
  () =>
    Effect.gen(function* () {
      const memoryReadsResult = yield* memoryReads;
      const { templateData, runs, settingsReads } = handle(memoryReadsResult);

      const loadResult = yield* Effect.promise(() =>
        templateData.load("ABCD2345", "note"),
      );
      expect(loadResult).toEqual({ kind: "not-found" });
      expect(settingsReads.count).toBe(1);
      const explicitLoad = yield* Effect.promise(() =>
        templateData.load("ABCD2345", "note", { settings: defaults }),
      );
      expect(explicitLoad).toEqual({ kind: "not-found" });
      expect(settingsReads.count).toBe(1);
      expect(runs.count).toBe(2);
    }),
);

it.effect("rejects with what failed to read the data", () =>
  Effect.gen(function* () {
    const unavailable = DbUnavailable.make({ message: "Unavailable" });
    const { templateData } = handle(
      Context.make(
        ZoteroReads,
        stubService<ZoteroReads["Service"]>("ZoteroReads", {
          snapshot: Effect.fail(unavailable),
        }),
      ),
    );

    const rejected = (load: () => Promise<unknown>) =>
      Effect.promise(() =>
        load().then(
          () => undefined,
          (error: unknown) => error,
        ),
      );
    const rejectedResult = yield* rejected(() =>
      templateData.load("ABCD2345", "note"),
    );
    expect(rejectedResult).toBe(unavailable);
    const citationRejection = yield* rejected(() =>
      templateData.loadCitation({ key: "ABCD2345" }, "main"),
    );
    expect(citationRejection).toBe(unavailable);
  }),
);

it.effect("settles a load after disposal as the bridge does", () =>
  Effect.gen(function* () {
    const scopeResult = yield* Scope.Scope;
    const scope = yield* Scope.fork(scopeResult);
    const reads = yield* Layer.buildWithScope(
      layerZoteroReads(
        inProcessClient(layerRcRef(memoryOpener(() => SEED).open)),
      ),
      scope,
    );
    const bridge = openTestBridge();
    const { templateData } = handle(reads, bridge);
    const settled = (load: () => Promise<unknown>) =>
      Effect.promise(() =>
        load().then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        ),
      );
    const settledResult = yield* settled(() =>
      templateData.load("ABCD2345", "note"),
    );
    expect(settledResult).toEqual({ value: { kind: "not-found" } });

    yield* Effect.promise(() => bridge[Symbol.asyncDispose]());
    yield* Scope.close(scope, Exit.void);

    const afterDispose = yield* settled(() =>
      templateData.load("ABCD2345", "note"),
    );
    expect(afterDispose).toMatchObject({ error: { _tag: "DbUnavailable" } });
  }),
);
