import { Effect, Layer, Queue, Stream } from "effect";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { TFile } from "obsidian";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { makeViewRegistry } from "@zotlit/obsidian-kit/view-atoms.ts";
import { buildRuntime } from "@zotlit/plugin-kernel/effect-layer.ts";

import { layerUnreadViewServices } from "./view-atoms.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import type { CitedBySnapshot } from "#obsidian/citation-index/service.ts";
import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

export interface CitedByHost {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly vault: MemoryVault;
  readonly metadataCache: MemoryMetadataCache;
  readonly workspace: MemoryWorkspace;
  readonly started: readonly string[];
  readonly stopped: readonly string[];
  readonly shownInLibrary: readonly string[];
  readonly pendingPreviewReads: number;
  whenPreviewsIdle(): Promise<void>;
  publish(key: string, snapshot: CitedBySnapshot): boolean;
  follow(path: string | null, key?: string | null): TFile | null;
  rename(path: string, next: string): void;
  remove(path: string): void;
  close(): Promise<void>;
}

export interface CitedByHostOptions {
  readonly getParsedNote?: CitationIndex["Service"]["getParsedNote"];
}

export async function makeCitedByHost(
  options: CitedByHostOptions = {},
): Promise<CitedByHost> {
  const vault = new MemoryVault();
  const metadataCache = new MemoryMetadataCache();
  const workspace = new MemoryWorkspace({ layoutReady: true });
  const started: string[] = [];
  const stopped: string[] = [];
  const shownInLibrary: string[] = [];
  const observers = new Map<string, (snapshot: CitedBySnapshot) => void>();
  const parse =
    options.getParsedNote ??
    ((file: TFile) =>
      cannotFail("The test supplies no parse for this note", file.path));
  let pendingPreviewReads = 0;
  const idleWaiters = new Set<() => void>();
  const stack = new AsyncDisposableStack();
  const runtime = buildRuntime(
    Layer.mergeAll(
      layerUnreadViewServices,
      layerHost({ vault, metadataCache, workspace }),
      Layer.mock(ShowInLibrary, {
        show: (indexedKey) =>
          Effect.sync(() => {
            shownInLibrary.push(indexedKey);
          }),
      }),
      Layer.mock(CitationIndex, {
        getParsedNote: (file) =>
          Effect.acquireUseRelease(
            Effect.sync(() => {
              pendingPreviewReads += 1;
            }),
            () => parse(file),
            () =>
              Effect.sync(() => {
                pendingPreviewReads -= 1;
                if (pendingPreviewReads > 0) return;
                for (const resolve of idleWaiters) resolve();
                idleWaiters.clear();
              }),
          ),
        citedBy: (key) =>
          Stream.callback<CitedBySnapshot>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                started.push(key);
                observers.set(key, (snapshot) => {
                  Queue.offerUnsafe(queue, snapshot);
                });
              }),
              () =>
                Effect.sync(() => {
                  observers.delete(key);
                  stopped.push(key);
                }),
            ),
          ),
      }),
    ),
    stack,
  );
  const registry = makeViewRegistry(await runtime.context(), { idleTTL: 0 });
  return {
    registry,
    vault,
    metadataCache,
    workspace,
    started,
    stopped,
    shownInLibrary,
    get pendingPreviewReads() {
      return pendingPreviewReads;
    },
    whenPreviewsIdle: () =>
      pendingPreviewReads === 0
        ? Promise.resolve()
        : new Promise((resolve) => {
            idleWaiters.add(resolve);
          }),
    publish: (key, snapshot) => {
      const observer = observers.get(key);
      observer?.(snapshot);
      return observer !== undefined;
    },
    follow: (path, key = null) => {
      if (path === null) {
        workspace.open(null);
        return null;
      }
      const file = vault.getFileByPath(path) ?? vault.add(path);
      file.extension = path.slice(path.lastIndexOf(".") + 1);
      metadataCache.setCache(path, {
        frontmatter: key === null ? {} : { "zotero-key": key },
      });
      workspace.open(file);
      return file;
    },
    rename: (path, next) => {
      const file = vault.getFileByPath(path);
      if (!file) throw new Error(`no file at ${path}`);
      const cache = metadataCache.getCache(path);
      if (cache) metadataCache.setCache(next, cache);
      vault.rename(file, next);
    },
    remove: (path) => vault.remove(path),
    close: async () => {
      registry.dispose();
      await stack.disposeAsync();
    },
  };
}
