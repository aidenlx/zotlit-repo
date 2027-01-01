import { it } from "@effect/vitest";
import { Effect } from "effect";
import type { TAbstractFile } from "obsidian";
import { describe, expect, vi } from "vitest";

import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { filenameSuffix } from "@zotlit/templates";

import { NotePathUnavailable, resolveRenderedNotePath } from "./note-path.ts";

import { EmptyFilenameError } from "#core/note-feature/filename.ts";

const FILE = stubService<TAbstractFile>("TAbstractFile", {});

const holding = (paths: Iterable<string>) => {
  const taken = new Set(paths);
  return MemoryVault.with({
    getAbstractFileByPath: (path: string) => (taken.has(path) ? FILE : null),
  });
};

const resolveIn = (
  vault: MemoryVault,
  rendered: string,
  reserved?: ReadonlySet<string>,
) =>
  resolveRenderedNotePath("literatures", rendered, reserved).pipe(
    Effect.provide(layerVaultFrom(vault)),
  );

describe("resolveRenderedNotePath", () => {
  it.effect("routes a slash in the rendered name into a subfolder", () =>
    Effect.gen(function* () {
      const { path } = yield* resolveIn(holding([]), "2020/smith:a");
      expect(path).toBe("literatures/2020/smith_a.md");
    }),
  );

  it.effect.each([
    ["trailing slash leaves empty name", "smith2020/"],
    ["suffix marker alone", filenameSuffix()],
  ] as const)("fails with an empty filename for %s", ([, input]) =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(resolveIn(holding([]), input));
      expect(error).toBeInstanceOf(NotePathUnavailable);
      expect(error.cause).toBeInstanceOf(EmptyFilenameError);
    }),
  );

  it.effect("returns the base name when there is no suffix marker", () =>
    Effect.gen(function* () {
      const { path } = yield* resolveIn(
        holding(["literatures/smith2020.md"]),
        "smith2020",
      );
      expect(path).toBe("literatures/smith2020.md");
    }),
  );

  it.effect("drops the marker when the base name is free", () =>
    Effect.gen(function* () {
      const { path } = yield* resolveIn(
        holding([]),
        `smith2020${filenameSuffix()}`,
      );
      expect(path).toBe("literatures/smith2020.md");
    }),
  );

  it.effect("looks for a taken name in the folder that the vault holds", () =>
    Effect.gen(function* () {
      const vault = new MemoryVault();
      vault.addFolder("Literatures");
      vault.add("Literatures/smith2020.md");
      const { path } = yield* resolveIn(vault, `smith2020${filenameSuffix(6)}`);
      expect(path).toMatch(/^Literatures\/smith2020_[A-Za-z0-9]{6}\.md$/);
    }),
  );

  it.effect("counts a reserved path as taken", () =>
    Effect.gen(function* () {
      const { path } = yield* resolveIn(
        holding([]),
        `smith2020${filenameSuffix(6)}`,
        new Set(["literatures/smith2020.md"]),
      );
      expect(path).toMatch(/^literatures\/smith2020_[A-Za-z0-9]{6}\.md$/);
    }),
  );

  it.effect("retries until it finds a free suffixed path", () =>
    Effect.gen(function* () {
      const lookup = vi
        .fn<(path: string) => TAbstractFile | null>()
        .mockReturnValueOnce(FILE)
        .mockReturnValueOnce(FILE)
        .mockReturnValue(null);
      const { path } = yield* resolveIn(
        MemoryVault.with({
          getAbstractFileByPath: lookup,
          getAbstractFileByPathInsensitive: () => null,
        }),
        `smith2020${filenameSuffix(6)}`,
      );
      expect(path).toMatch(/^literatures\/smith2020_[A-Za-z0-9]{6}\.md$/);
      expect(lookup).toHaveBeenCalledTimes(3);
    }),
  );

  it.effect(
    "fails rather than returning a colliding path when every attempt collides",
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          resolveIn(
            MemoryVault.with({ getAbstractFileByPath: () => FILE }),
            `smith2020${filenameSuffix(6)}`,
          ),
        );
        expect(error).toBeInstanceOf(NotePathUnavailable);
        expect(error.message).toMatch(/Could not find an available filename/);
      }),
  );
});
