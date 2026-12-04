import { it } from "@effect/vitest";
import { Effect, Layer, Queue, Stream } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect } from "vitest";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { scopedViewRegistry } from "@zotlit/obsidian-kit/__fixtures__/view-atoms.ts";
import { activeNoteAtom } from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";

import { activeCitedByAtom, citedByAtom } from "./atoms.ts";
import type { CitedBySnapshot } from "./service.ts";
import { CitationIndex } from "./service.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";

const snapshot = (coverage: CitedBySnapshot["coverage"]): CitedBySnapshot => ({
  groups: [],
  coverage,
  resolution: null,
});

const host = Effect.gen(function* () {
  const vault = new MemoryVault();
  const metadataCache = new MemoryMetadataCache();
  const workspace = new MemoryWorkspace({ layoutReady: true });
  const started: string[] = [];
  const publish = new Map<string, (snapshot: CitedBySnapshot) => void>();
  const starts = yield* Queue.unbounded<string>();
  const stopped = yield* Queue.unbounded<string>();
  const context = yield* Layer.build(
    Layer.mergeAll(
      layerUnreadViewServices,
      layerHost({ vault, metadataCache, workspace }),
      Layer.mock(CitationIndex, {
        citedBy: (key) =>
          Stream.callback<CitedBySnapshot>((queue) =>
            Effect.acquireRelease(
              Effect.sync(() => {
                started.push(key);
                Queue.offerUnsafe(starts, key);
                publish.set(key, (snapshot) => {
                  Queue.offerUnsafe(queue, snapshot);
                });
              }),
              () =>
                Effect.sync(() => {
                  publish.delete(key);
                  Queue.offerUnsafe(stopped, key);
                }),
            ),
          ),
      }),
    ),
  );
  const registry = yield* scopedViewRegistry(context);
  const openNote = (path: string, key: string) => {
    const file = vault.add(path);
    file.extension = "md";
    metadataCache.setCache(path, { frontmatter: { "zotero-key": key } });
    workspace.open(file);
    return file;
  };
  return {
    vault,
    workspace,
    registry,
    started,
    starts,
    publish,
    stopped,
    openNote,
  };
});

const until = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  accept: (value: A) => boolean,
) =>
  AtomRegistry.toStream(registry, atom).pipe(
    Stream.filter((value) => accept(value)),
    Stream.runHead,
  );

it.effect("leaves that read one key share one observer", () =>
  Effect.gen(function* () {
    const { registry, started, publish } = yield* host;
    registry.mount(citedByAtom("ABCD2345"));
    registry.mount(citedByAtom("ABCD2345"));
    expect(registry.get(citedByAtom("ABCD2345"))).toBeNull();
    expect(started).toEqual(["ABCD2345"]);

    const complete = snapshot("complete");
    publish.get("ABCD2345")?.(complete);
    yield* until(
      registry,
      citedByAtom("ABCD2345"),
      (value) => value === complete,
    );
  }).pipe(Effect.scoped),
);

it.effect(
  "the active Cited By observes a new key only when the key changes",
  () =>
    Effect.gen(function* () {
      const host_ = yield* host;
      const { vault, workspace, registry, started, publish, stopped } = host_;
      const { starts, openNote } = host_;
      registry.mount(activeCitedByAtom);
      expect(registry.get(activeCitedByAtom)).toBeNull();

      const paper = openNote("paper.md", "ABCD2345");
      const item = yield* Queue.take(starts);
      expect(item).toBe("ABCD2345");
      const first = snapshot("complete");
      publish.get("ABCD2345")?.(first);
      yield* until(registry, activeCitedByAtom, (value) => value === first);

      vault.rename(paper, "moved.md");
      openNote("duplicate.md", "ABCD2345");
      yield* until(
        registry,
        activeNoteAtom,
        (note) => note.path === "duplicate.md",
      );

      openNote("second.md", "ZZZ99999g7");
      const startedKey = yield* Queue.take(starts);
      expect(startedKey).toBe("ZZZ99999g7");
      const firstStopped = yield* Queue.take(stopped);
      expect(firstStopped).toBe("ABCD2345");
      expect(started).toEqual(["ABCD2345", "ZZZ99999g7"]);

      const plain = vault.add("plain.md");
      plain.extension = "md";
      workspace.open(plain);
      const secondStopped = yield* Queue.take(stopped);
      expect(secondStopped).toBe("ZZZ99999g7");
      expect(registry.get(activeCitedByAtom)).toBeNull();
    }).pipe(Effect.scoped),
);
