import { it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import type * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect } from "vitest";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { MemoryWorkspace } from "@zotlit/obsidian-kit/__fixtures__/obsidian-workspace.ts";
import { scopedViewRegistry } from "@zotlit/obsidian-kit/__fixtures__/view-atoms.ts";

import { makeFile } from "./__fixtures__/note-index.ts";
import type { ActiveNote } from "./atoms.ts";
import { activeNoteAtom, noteIndexSnapshotAtom } from "./atoms.ts";
import type { NoteIndexChange } from "./service.ts";
import { NoteIndex } from "./service.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";

function host() {
  const vault = new MemoryVault();
  const metadataCache = new MemoryMetadataCache();
  const workspace = new MemoryWorkspace({ layoutReady: true });
  return {
    vault,
    metadataCache,
    workspace,
    registry: Effect.flatMap(
      Layer.build(
        Layer.merge(
          layerUnreadViewServices,
          layerHost({ vault, metadataCache, workspace }),
        ),
      ),
      (context) => scopedViewRegistry(context),
    ),
  };
}

const until = <A>(
  registry: AtomRegistry.AtomRegistry,
  atom: Atom.Atom<A>,
  accept: (value: A) => boolean,
) =>
  AtomRegistry.toStream(registry, atom).pipe(
    Stream.filter((value) => accept(value)),
    Stream.runHead,
  );

const note = (path: string | null, key: string | null) => (value: ActiveNote) =>
  value.path === path && value.key === key;

it.effect("follows the active note and the key in its frontmatter", () =>
  Effect.gen(function* () {
    const { vault, metadataCache, workspace, registry: make } = host();
    const registry = yield* make;
    registry.mount(activeNoteAtom);
    expect(registry.get(activeNoteAtom)).toEqual({ path: null, key: null });

    const paper = vault.add("paper.md");
    paper.extension = "md";
    metadataCache.setCache("paper.md", {
      frontmatter: { "zotero-key": "ABCD2345" },
    });
    workspace.open(paper);
    yield* until(registry, activeNoteAtom, note("paper.md", "ABCD2345"));

    metadataCache.change(paper, {
      frontmatter: { "zotero-key": "ZZZ99999g7" },
    });
    yield* until(registry, activeNoteAtom, note("paper.md", "ZZZ99999g7"));

    metadataCache.setCache("moved.md", {
      frontmatter: { "zotero-key": "ZZZ99999g7" },
    });
    vault.rename(paper, "moved.md");
    yield* until(registry, activeNoteAtom, note("moved.md", "ZZZ99999g7"));

    const pdf = vault.add("paper.pdf");
    pdf.extension = "pdf";
    workspace.open(pdf);
    yield* until(registry, activeNoteAtom, note("paper.pdf", null));
  }).pipe(Effect.scoped),
);

it.effect("a deleted active note leaves no note to follow", () =>
  Effect.gen(function* () {
    const { vault, metadataCache, workspace, registry: make } = host();
    const registry = yield* make;
    registry.mount(activeNoteAtom);
    const paper = vault.add("paper.md");
    paper.extension = "md";
    metadataCache.setCache("paper.md", {
      frontmatter: { "zotero-key": "ABCD2345" },
    });
    workspace.open(paper);
    yield* until(registry, activeNoteAtom, note("paper.md", "ABCD2345"));

    vault.remove("paper.md");
    yield* until(registry, activeNoteAtom, note(null, null));
  }).pipe(Effect.scoped),
);

it.effect("takes the changes that wait into one snapshot", () =>
  Effect.gen(function* () {
    const [a, b] = [makeFile("a.md"), makeFile("b.md")];
    const waiting: [NoteIndexChange, ...NoteIndexChange[]] = [
      { type: "changed", file: a },
      { type: "frontmatter-changed", file: a },
      { type: "changed", file: b },
    ];
    const later: [NoteIndexChange] = [{ type: "frontmatter-changed", file: b }];
    const registry = yield* Effect.flatMap(
      Layer.build(
        Layer.mergeAll(
          layerUnreadViewServices,
          layerHost(),
          Layer.mock(NoteIndex, {
            changes: Stream.fromArrays(waiting, later),
            getIndexedItemKeys: Effect.succeed([]),
            getPropertyNames: Effect.succeed([]),
          }),
        ),
      ),
      (context) => scopedViewRegistry(context),
    );
    const latest = yield* until(
      registry,
      noteIndexSnapshotAtom,
      ({ paths }) => paths["b.md"] === 2,
    );
    expect(Option.getOrThrow(latest)).toMatchObject({
      paths: { "a.md": 2 },
      structureRevision: 1,
    });
  }).pipe(Effect.scoped),
);
