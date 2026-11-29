import { it } from "@effect/vitest";
import {
  Context,
  Effect,
  Layer,
  Option,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect";
import { RpcClientError } from "effect/rpc";
import { describe, expect } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { PackBinaryStatus } from "@zotlit/resource-pack/status.ts";
import {
  inProcessClient,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import {
  layerZoteroReads,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import { layerRcRef } from "@zotlit/zotero-reads/worker/connection.ts";

import { layerSearchIndex, SearchIndex } from "./service.ts";

import {
  layerSearchComponentInEngine,
  SearchComponent,
  SEARCH_INDEX_ROW,
} from "#obsidian/item-lookup/search-component.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "#obsidian/managed-binary/__fixtures__.ts";

const ENTRY = new TextEncoder().encode("search component");
const PINS = await acceptedPins({ "search-tokenizer-test": ENTRY });
const PACK = await packFile({ "search-tokenizer-test": ENTRY });

const indexOn = (
  device: ReturnType<typeof packDevice>,
  reads: Layer.Layer<ZoteroReads> = layerZoteroReads(
    inProcessClient(layerRcRef(memoryOpener(() => "").open)),
  ),
  component: Layer.Layer<SearchComponent> = layerSearchComponentInEngine,
) =>
  Effect.map(
    Layer.build(
      layerSearchIndex.pipe(
        Layer.provide([layerPackDevice(device), reads, component]),
      ),
    ),
    (context) => Context.get(context, SearchIndex),
  );

const readsState = (state: ZoteroReadsState["state"]): ZoteroReadsState => ({
  state,
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: null,
});

const answering = (
  status: Effect.Effect<PackBinaryStatus, RpcClientError.RpcClientError>,
  changes: Stream.Stream<ZoteroReadsState> = Stream.never,
) =>
  Layer.mock(ZoteroReads, {
    changes,
    reads: stubService<ZoteroReadsApi>("ZoteroReadsApi", {
      SearchIndexStatus: () => status as never,
    }),
  });

describe("Search index", () => {
  it.effect("states the status of the index that the worker gives", () =>
    Effect.gen(function* () {
      const service = yield* indexOn(packDevice(PACK, "1.0.0", PINS));

      expect(yield* service.check).toEqual({ kind: "ready", version: "1" });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "states the reason of an index that is not complete, and asks again when the worker serves after a stop",
    () =>
      Effect.gen(function* () {
        const state = yield* SubscriptionRef.make(readsState("ready"));
        const status = yield* Ref.make<PackBinaryStatus>({
          kind: "failed",
          detail: "The search index is not complete: disk I/O error",
        });
        const service = yield* indexOn(
          packDevice(PACK, "1.0.0", PINS),
          answering(Ref.get(status), SubscriptionRef.changes(state)),
        );
        expect(yield* service.check).toEqual({
          kind: "failed",
          detail: "The search index is not complete: disk I/O error",
        });

        yield* SubscriptionRef.set(state, readsState("degraded"));
        yield* Ref.set(status, { kind: "ready", version: "1" });
        yield* SubscriptionRef.set(state, readsState("ready"));

        expect(
          yield* Stream.runHead(
            Stream.filter(service.changes, ({ kind }) => kind === "ready"),
          ),
        ).toEqual(Option.some({ kind: "ready", version: "1" }));
      }).pipe(Effect.scoped),
  );

  it.effect.each([
    ["an installed pack as failed", PACK, "failed"],
    ["no pack as pack-absent", null, "pack-absent"],
  ] as const)("reads a worker that does not answer with %s", ([, file, kind]) =>
    Effect.gen(function* () {
      const service = yield* indexOn(
        packDevice(file, "1.0.0", PINS),
        answering(
          Effect.fail(
            new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({
                message: "No database worker",
                cause: undefined,
              }),
            }),
          ),
        ),
      );

      expect(yield* service.check).toMatchObject({ kind });
    }).pipe(Effect.scoped),
  );

  it.effect.each<[string, PackBinaryStatus]>([
    ["no pack", { kind: "pack-absent" }],
    ["a pack too old", { kind: "pack-outdated" }],
    ["a pack too new", { kind: "plugin-outdated" }],
    ["a damaged pack", { kind: "pack-damaged" }],
    ["a refused load", { kind: "failed", detail: "load disallowed" }],
    ["no entry for the platform", { kind: "failed", detail: "Linux riscv64" }],
  ])(
    "states the state of the search component for %s, as the Search component row does",
    ([, missing]) =>
      Effect.gen(function* () {
        const service = yield* indexOn(
          packDevice(PACK, "1.0.0", PINS),
          answering(Effect.succeed({ kind: "pack-absent" })),
          Layer.succeed(
            SearchComponent,
            SearchComponent.of({
              missing: Effect.succeed(missing),
              indexRow: SEARCH_INDEX_ROW,
            }),
          ),
        );

        expect(yield* service.check).toEqual(missing);
      }),
  );

  it.effect(
    "states the index of the worker again when the search component changes and is ready",
    () =>
      Effect.gen(function* () {
        const missing = yield* SubscriptionRef.make<PackBinaryStatus | null>({
          kind: "pack-damaged",
        });
        const service = yield* indexOn(
          packDevice(PACK, "1.0.0", PINS),
          answering(Effect.succeed({ kind: "ready", version: "1" })),
          Layer.succeed(
            SearchComponent,
            SearchComponent.of({
              missing: SubscriptionRef.get(missing),
              indexRow: SEARCH_INDEX_ROW,
              changes: SubscriptionRef.changes(missing),
            }),
          ),
        );
        expect(yield* service.check).toEqual({ kind: "pack-damaged" });

        yield* SubscriptionRef.set(missing, null);

        expect(
          yield* Stream.runHead(
            Stream.filter(service.changes, ({ kind }) => kind === "ready"),
          ),
        ).toEqual(Option.some({ kind: "ready", version: "1" }));
      }),
  );
});
