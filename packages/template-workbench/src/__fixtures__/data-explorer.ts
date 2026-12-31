import { Effect, Layer } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { HostFiles } from "@zotlit/host-files/obsidian/service.ts";
import type { ContractRoot } from "@zotlit/db";
import type { HostSources } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { whenAtom } from "#__fixtures__/atoms.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import type { SearchHit } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import type { TemplateRoot, WorkbenchItemChoice } from "#obsidian/workbench-ui/index.tsx";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";

import { layerUnreadViewServices } from "@zotlit/notes/__fixtures__/view-atoms.ts";
import { TemplateDataReads } from "@zotlit/notes/desktop/template/data-reads.ts";
import { TemplateDataError } from "@zotlit/notes/obsidian/template/data.ts";
import type {
  TemplateDataLoader,
  TemplateDataLoadResult,
} from "@zotlit/notes/obsidian/template/data.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";

import {
  holdExplorerModel,
  makeExplorerModel,
  refresh,
  setTarget,
} from "#desktop/data-explorer/model.ts";
import type { ExplorerModel, ExplorerSession, ExplorerState } from "#desktop/data-explorer/model.ts";

export interface ExplorerReads {
  read?(
    indexedKey: string,
    root: ContractRoot,
  ): Promise<TemplateDataLoadResult>;
  readCitation?: TemplateDataLoader["loadCitation"];
  recent?(): Effect.Effect<SearchHit[]>;
}

export interface ExplorerHost {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly cancelled: readonly string[];
  whenRead(times: number): Promise<void>;
  whenCancelled(times: number): Promise<void>;
  changeZotero(): void;
  zoteroSubscribers(): number;
  whenZoteroSubscribers(ready: (count: number) => boolean): Promise<void>;
  openSession(): ExplorerSessionHandle;
  setJavascriptEnabled(enabled: boolean): void;
  whenPermissionSubscribers(ready: (count: number) => boolean): Promise<void>;
  close(): Promise<void>;
}

export interface ExplorerSessionHandle extends Disposable {
  readonly model: ExplorerModel;
  state(): ExplorerState;
  apply(transition: (session: ExplorerSession) => ExplorerSession): void;
  setTarget(
    item: WorkbenchItemChoice | null,
    root: TemplateRoot,
    annotationId?: string | null,
  ): void;
  refresh(): void;
  until(ready: (state: ExplorerState) => boolean): Promise<void>;
  ready(): Promise<void>;
}

function counter() {
  let count = 0;
  const waiters = new Set<{ readonly times: number; readonly resolve: () => void }>();
  return {
    bump() {
      count += 1;
      for (const waiter of waiters)
        if (count >= waiter.times) {
          waiters.delete(waiter);
          waiter.resolve();
        }
    },
    when: (times: number) =>
      count >= times
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.add({ times, resolve })),
  };
}

const fromPromise = <A>(evaluate: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: (signal) => evaluate(signal),
    catch: (cause) => TemplateDataError.make({ cause }),
  });

export async function makeExplorerHost(
  reads: ExplorerReads = {},
  sources: HostSources = {},
): Promise<ExplorerHost> {
  const stack = new AsyncDisposableStack();
  const zotero = testEvent<ZoteroReadsEvent>();
  const cancelled: string[] = [];
  const readCalls = counter();
  const cancels = counter();
  const permissions = testEvent<void>();
  let javascriptEnabled = false;
  const runtime = buildRuntime(
    Layer.mergeAll(
      layerUnreadViewServices,
      Layer.mock(HostFiles, {}),
      layerHost(sources),
      Layer.mock(ItemLookup, {
        search: () =>
          Effect.suspend(() => reads.recent?.() ?? Effect.succeed([])),
        openSession: Effect.succeed({ search: () => Effect.succeed([]) }),
      }),
      Layer.mock(TemplateDataReads, {
        read: (indexedKey, root) =>
          fromPromise((signal) => {
            signal.addEventListener("abort", () => {
              cancelled.push(indexedKey);
              cancels.bump();
            });
            const result = reads.read
              ? reads.read(indexedKey, root)
              : Promise.reject(new Error(`no read for ${indexedKey}`));
            readCalls.bump();
            return result;
          }),
        readCitation: (selector, variant) =>
          fromPromise(() =>
            reads.readCitation
              ? reads.readCitation(selector, variant)
              : Promise.reject(new Error("no Citation read")),
          ),
      }),
      Layer.mock(Template, {
        javascriptTemplatesEnabled: Effect.sync(() => javascriptEnabled),
        compileEvents: permissions.stream,
      }),
      Layer.mock(ZoteroReads, {
        reads: stubService<ZoteroReads["Service"]["reads"]>(
          "ZoteroReadsApi",
          {},
        ),
        events: zotero.stream,
      }),
    ),
    stack,
  );
  const registry = makeViewRegistry(await runtime.context(), { idleTTL: 0 });
  return {
    registry,
    cancelled,
    whenRead: readCalls.when,
    whenCancelled: cancels.when,
    setJavascriptEnabled: (enabled) => {
      javascriptEnabled = enabled;
      permissions.emit();
    },
    whenPermissionSubscribers: permissions.whenSubscribers,
    changeZotero: () => zotero.emit({ _tag: "changed" }),
    zoteroSubscribers: () => zotero.subscribers,
    whenZoteroSubscribers: zotero.whenSubscribers,
    openSession: () => {
      const model = makeExplorerModel();
      const release = holdExplorerModel(registry, model);
      const apply = (
        transition: (session: ExplorerSession) => ExplorerSession,
      ) => registry.update(model.session, transition);
      return {
        model,
        state: () => registry.get(model.state),
        apply,
        setTarget: (item, root, annotationId = null) =>
          apply(setTarget(item, root, annotationId)),
        refresh: () => apply(refresh),
        until: (ready) => whenAtom(registry, model.state, ready),
        ready: () =>
          whenAtom(registry, model.loaded, (loaded) => !loaded.waiting),
        [Symbol.dispose]: release,
      };
    },
    close: async () => {
      registry.dispose();
      await stack.disposeAsync();
    },
  };
}
