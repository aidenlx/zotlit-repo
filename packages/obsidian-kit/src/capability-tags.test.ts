import { it } from "@effect/vitest";
import { Context, Effect, Option } from "effect";
import { expect } from "vitest";

import { regex } from "@zotlit/config/regex";

import { layerHost } from "#__fixtures__/obsidian-host-app.ts";

// Each module of a capability tag exports layer<Tag>From beside the tag.
const LAYER_FROM = regex("^layer(?<tag>\\w+)From$");
const modules = import.meta.glob<Record<string, unknown>>(
  ["./obsidian-*.ts", "!./obsidian-*.test.ts"],
  { eager: true },
);
const fixtures = new Set(
  Object.keys(import.meta.glob("./__fixtures__/obsidian-*.ts")),
);

const tags = Object.entries(modules).flatMap(([path, exports]) =>
  Object.keys(exports).flatMap((name) => {
    const tag = LAYER_FROM.exec(name)?.groups.tag;
    return tag === undefined ? [] : [{ path, tag, key: exports[tag] }];
  }),
);

it("finds each capability tag by its layer<Tag>From export", () => {
  expect(tags.map(({ tag }) => tag)).toContain("MetadataCache");
});

it("gives each capability tag an in-memory source in __fixtures__", () => {
  const missing = tags
    .map(({ path }) => path.replace("./", "./__fixtures__/"))
    .filter((fixture) => !fixtures.has(fixture));
  expect(
    missing,
    "Add the in-memory source of the tag (MemoryMetadataCache in __fixtures__/obsidian-metadata-cache.ts is the model)",
  ).toEqual([]);
});

it.effect("provides each capability tag through layerHost()", () =>
  Effect.gen(function* () {
    const missing: string[] = [];
    for (const { tag, key } of tags) {
      if (!Context.isKey(key)) {
        missing.push(`${tag} (no tag export of that name)`);
        continue;
      }
      const service = yield* Effect.serviceOption(key);
      if (Option.isNone(service)) missing.push(tag);
    }
    expect(
      missing,
      "Add layer<Tag>From over the in-memory source to layerHost in __fixtures__/obsidian-host-app.ts",
    ).toEqual([]);
  }).pipe(Effect.provide(layerHost())),
);
