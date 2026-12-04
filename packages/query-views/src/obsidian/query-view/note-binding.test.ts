import { it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect } from "vitest";

import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { scopedViewRegistry } from "@zotlit/obsidian-kit/__fixtures__/view-atoms.ts";

import { makeNoteBindingAtom } from "./note-binding.ts";

import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";

it.effect(
  "follows only the source note's Item key, including when it becomes unbound",
  () =>
    Effect.gen(function* () {
      const vault = new MemoryVault();
      const metadata = new MemoryMetadataCache();
      const source = vault.add("Lab.md");
      source.extension = "md";
      const other = vault.add("Other.md");
      other.extension = "md";
      metadata.setCache(source.path, {
        frontmatter: { "zotero-key": "RUGIER24" },
      });
      metadata.setCache(other.path, {
        frontmatter: { "zotero-key": "OTHERK34" },
      });
      const context = yield* Layer.build(
        Layer.merge(
          layerUnreadViewServices,
          layerHost({ vault, metadataCache: metadata }),
        ),
      );
      const registry = yield* scopedViewRegistry(context);
      const binding = makeNoteBindingAtom(() => source.path, "RUGIER24");
      registry.mount(binding);
      const values = yield* AtomRegistry.toStream(registry, binding).pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      );

      metadata.change(other, {
        frontmatter: { "zotero-key": "IGNORED25" },
      });
      metadata.change(source, {
        frontmatter: { "zotero-key": "SMITHJ25" },
      });
      metadata.change(source, {});

      const valuesResult = yield* Fiber.join(values);
      expect(Array.from(valuesResult)).toEqual(["RUGIER24", "SMITHJ25", null]);
    }).pipe(Effect.scoped),
);
