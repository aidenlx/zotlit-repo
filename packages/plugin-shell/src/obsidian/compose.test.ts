import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Schema } from "effect";

import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";

import type { ShellBase } from "./base.ts";
import { featureServices, settingsDefinitionOf } from "./compose.ts";
import type { Feature, ServiceGroup, Tag } from "./feature.ts";
import { defineFeature, extendFeature } from "./feature.ts";

class First extends Context.Service<First, string>()("zotlit/test/First") {}
class Second extends Context.Service<Second, string>()("zotlit/test/Second") {}

const base = Layer.succeedContext(
  Context.makeUnsafe<ShellBase>(new Map<string, unknown>()),
);

const started: string[] = [];

const group = (
  name: string,
  ports: { readonly provides?: Tag[]; readonly requires?: Tag[] } = {},
): ServiceGroup => ({
  name,
  provides: ports.provides ?? [],
  requires: ports.requires ?? [],
  layer: Layer.effectDiscard(Effect.sync(() => started.push(name))),
});

const startOrder = Effect.fnUntraced(function* (features: readonly Feature[]) {
  started.length = 0;
  yield* Layer.build(featureServices(features, base));
  return [...started];
}, Effect.scoped);

const composing =
  (...services: ServiceGroup[]) =>
  () =>
    featureServices([defineFeature({ name: "notes", services })], base);

describe("featureServices", () => {
  it("refuses a group that reads a tag no composed feature fills", () => {
    expect(composing(group("Reader", { requires: [First] }))).toThrow(
      "Reader reads zotlit/test/First, which no composed feature fills",
    );
  });

  it("refuses two groups that fill one tag", () => {
    expect(
      composing(
        group("One", { provides: [First] }),
        group("Other", { provides: [First] }),
      ),
    ).toThrow("zotlit/test/First is filled by both One and Other");
  });

  it("refuses groups that read each other", () => {
    expect(
      composing(
        group("Apart"),
        group("One", { provides: [First], requires: [Second] }),
        group("Other", { provides: [Second], requires: [First] }),
      ),
    ).toThrow("These groups read each other in a cycle: One, Other");
  });

  it.effect(
    "starts a group after the groups it reads, and free groups in host order with a feature's base before its extension",
    () =>
      Effect.gen(function* () {
        const notes = extendFeature(
          defineFeature({
            name: "notes",
            services: [
              group("NotesBase"),
              group("NotesReader", { requires: [First, Workspace] }),
            ],
          }),
          { services: [group("NotesDesktop")] },
        );
        const citations = defineFeature({
          name: "citations",
          services: [
            group("Citations"),
            group("Source", { provides: [First] }),
          ],
        });
        const notesFirst = yield* startOrder([notes, citations]);
        const citationsFirst = yield* startOrder([citations, notes]);
        expect(notesFirst).toEqual([
          "NotesBase",
          "NotesDesktop",
          "Citations",
          "Source",
          "NotesReader",
        ]);
        expect(citationsFirst).toEqual([
          "Citations",
          "Source",
          "NotesBase",
          "NotesReader",
          "NotesDesktop",
        ]);
      }),
  );
});

describe("settingsDefinitionOf", () => {
  it("refuses a settings key that two slices claim", () => {
    const slice = settingsSlice(
      { "test.key": Schema.String },
      { "test.key": "" },
    );
    const feature = (name: string) =>
      defineFeature({ name, settings: [slice] });
    expect(() =>
      settingsDefinitionOf([feature("notes"), feature("citations")]),
    ).toThrow("citations claims the settings key test.key twice");
  });
});
