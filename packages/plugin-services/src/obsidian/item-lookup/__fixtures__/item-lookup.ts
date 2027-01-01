import type { LibraryScopeState } from "#obsidian/library-scope/service.ts";
import type { OnlineLibraryStatus } from "#obsidian/library-source/status.ts";
import type { LibrarySource } from "#obsidian/library-source/tag.ts";
import type { Scope } from "effect";
import { DateTime, Effect, Layer, Stream, SubscriptionRef } from "effect";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { effectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import { layerZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { AvailableLibrary } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import type { ItemLookupHandle } from "#obsidian/item-lookup/handle.ts";
import { bindItemLookup } from "#obsidian/item-lookup/handle.ts";
import type { SearchComponent } from "#obsidian/item-lookup/search-component.ts";
import { layerSearchComponentInEngine } from "#obsidian/item-lookup/search-component.ts";
import { ItemLookup, layerItemLookup } from "#obsidian/item-lookup/service.ts";

import { LibraryScope } from "#obsidian/library-scope/service.ts";
import { UseLedger } from "#obsidian/use-ledger/service.ts";

export function scopeState(
  libraries: readonly AvailableLibrary[] | null,
): LibraryScopeState {
  return {
    current: libraries && {
      mode: "all",
      invalid: false,
      available: libraries,
      unavailable: [],
    },
    all: null,
    invalid: false,
    effective: { mode: "all" },
    libraryRows: null,
  };
}

export const DOWNLOADED_COPY = {
  libraries: [
    {
      library: { type: "user", id: 42 },
      committedVersion: 10,
      lastSync: toInstant(DateTime.makeUnsafe("2026-11-20T09:30:00Z")),
      retained: { deferred: 0, skipped: 0 },
    },
  ],
} as const;

export function onlineStatus(
  patch: Partial<WebSyncStatus> = {},
): OnlineLibraryStatus {
  return {
    kind: "running",
    sync: {
      state: "ready",
      syncing: false,
      syncId: null,
      waitingForReaders: false,
      problem: null,
      progress: null,
      zoteroLocale: "en-US",
      unconsentedUserID: null,
      libraries: [],
      groupVersions: {},
      ...patch,
    },
    account: null,
    serverSchemaVersion: null,
  };
}

export function layerLibraryScopeOf(
  state: SubscriptionRef.SubscriptionRef<LibraryScopeState>,
): Layer.Layer<LibraryScope> {
  return Layer.mock(LibraryScope, {
    current: Effect.map(SubscriptionRef.get(state), (held) => held.current),
    changes: SubscriptionRef.changes(state),
  });
}

export function layerTestItemLookup(
  reads: Layer.Layer<ZoteroReads>,
  scope: Layer.Layer<LibraryScope>,
  {
    notifier = testNotifier().layer,
    component = layerSearchComponentInEngine,
    source,
  }: {
    notifier?: Layer.Layer<Notifier>;
    component?: Layer.Layer<SearchComponent>;
    source?: Layer.Layer<LibrarySource>;
  } = {},
): Layer.Layer<ItemLookup> {
  return layerItemLookup.pipe(
    Layer.provide(
      Layer.mergeAll(
        reads,
        scope,
        Layer.mock(UseLedger, { uses: Effect.succeed({}) }),
        notifier,
        component,
        source ?? Layer.empty,
        layerDeviceStorageFrom(new MemoryDeviceStorage()),
        testPluginHost({ manifest: { id: "zotlit" } }).layer,
      ),
    ),
  );
}

export async function buildItemLookup(
  client: Effect.Effect<ZoteroReadsClient, never, Scope.Scope>,
  libraries: readonly AvailableLibrary[],
  stack: AsyncDisposableStack,
): Promise<ItemLookupHandle> {
  const runtime = buildRuntime(
    layerTestItemLookup(
      layerZoteroReads(client),
      Layer.mock(LibraryScope, {
        current: Effect.succeed(scopeState(libraries).current),
        changes: Stream.make(scopeState(libraries)),
      }),
    ),
    stack,
  );
  await runtime.context();
  return bindItemLookup(effectBridge(runtime), runtime.runSync(ItemLookup));
}
