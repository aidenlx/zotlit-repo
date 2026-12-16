import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import type { PluginDataError } from "./plugin-data.ts";
import { layerPluginData, PluginData } from "./plugin-data.ts";

import { testPluginData } from "#__fixtures__/plugin-data.ts";
import { pluginFolder } from "#__fixtures__/plugin-folder.ts";

const dir = ".obsidian/plugins/zotlit";
const json = (value: unknown) => JSON.stringify(value, undefined, 2);
const before = { __VERSION__: 11, theme: "dark" };
const after = { __VERSION__: 11, theme: "light" };

type Folder = ReturnType<typeof pluginFolder>;

/** The plugin data of one window over the folder. */
const open = (folder: Folder) =>
  PluginData.pipe(
    Effect.provide(layerPluginData(dir, folder.session().app.vault.adapter)),
  );

/** What one start of the plugin loads from the folder. */
const loadOf = (folder: Folder) =>
  open(folder).pipe(Effect.flatMap((data) => data.load));

/** Runs the effect until the next write of the file stops, as when a reload ends the window. */
const cutDuring = Effect.fnUntraced(function* (
  folder: Folder,
  { name, keep }: { readonly name: string; readonly keep: number },
  effect: Effect.Effect<unknown, PluginDataError>,
) {
  const stopped = folder.cutNextWrite(name, keep);
  yield* Effect.forkDetach(effect);
  yield* Effect.promise(() => stopped);
});

describe("layerPluginData", () => {
  it.effect("reads data.json and writes it with Obsidian's indent", () =>
    Effect.gen(function* () {
      const folder = pluginFolder({ "data.json": json(before) });
      const data = yield* open(folder);

      const loaded = yield* data.load;
      expect(loaded).toEqual(before);
      yield* data.save(after);
      expect(Object.fromEntries(folder.files)).toEqual({
        "data.json": json(after),
        "data.json.bak": json(after),
      });
    }),
  );

  it.effect("loads no data when data.json is missing", () =>
    Effect.gen(function* () {
      const folder = pluginFolder({ "data.json.bak": json(before) });

      const loaded = yield* loadOf(folder);
      expect(loaded).toBeNull();
    }),
  );

  it.effect.each([
    { cut: "data.json.bak", keep: 0, loads: before },
    { cut: "data.json.bak", keep: 9, loads: before },
    { cut: "data.json", keep: 0, loads: after },
    { cut: "data.json", keep: 9, loads: after },
  ])(
    "loads $loads.theme after a cut write of $cut that keeps $keep characters",
    ({ cut, keep, loads }) =>
      Effect.gen(function* () {
        const folder = pluginFolder({
          "data.json": json(before),
          "data.json.bak": json(before),
        });
        const data = yield* open(folder);
        yield* data.load;
        yield* cutDuring(folder, { name: cut, keep }, data.save(after));

        const loaded = yield* loadOf(folder);
        expect(loaded).toEqual(loads);
        expect(JSON.parse(folder.files.get("data.json")!) as unknown).toEqual(
          loads,
        );
      }),
  );

  it.effect("loads the backup again when the restore of data.json is cut", () =>
    Effect.gen(function* () {
      const folder = pluginFolder({
        "data.json": "",
        "data.json.bak": json(before),
      });
      yield* cutDuring(folder, { name: "data.json", keep: 3 }, loadOf(folder));
      expect(folder.files.get("data.json.bak")).toBe(json(before));

      const loaded = yield* loadOf(folder);
      expect(loaded).toEqual(before);
    }),
  );

  it.effect(
    "keeps the backup while data.json is damaged, so a cut save loses no complete copy",
    () =>
      Effect.gen(function* () {
        const folder = pluginFolder({
          "data.json": json(before),
          "data.json.bak": json(before),
        });
        const data = yield* open(folder);
        yield* data.load;
        folder.failNextWrite("data.json", new Error("EIO: i/o error"));
        yield* Effect.flip(data.save({ ...after, theme: "first" }));
        folder.files.set("data.json", "");
        yield* cutDuring(
          folder,
          { name: "data.json", keep: 4 },
          data.save(after),
        );

        expect(folder.files.get("data.json.bak")).toBe(
          json({ ...after, theme: "first" }),
        );
        const loaded = yield* loadOf(folder);
        expect(loaded).toEqual({
          ...after,
          theme: "first",
        });
      }),
  );

  it.effect("loads undefined when data.json is damaged and has no backup", () =>
    Effect.gen(function* () {
      const folder = pluginFolder({ "data.json": "{" });

      const loaded = yield* loadOf(folder);
      expect(loaded).toBeUndefined();
      expect(folder.files.get("data.json")).toBe("{");
    }),
  );

  it.effect(
    "fails with the error of the disk, and leaves data.json as it was when the backup write fails",
    () =>
      Effect.gen(function* () {
        const disk = new Error("EACCES: permission denied");
        const folder = pluginFolder({ "data.json": json(before) });
        const data = yield* open(folder);
        folder.failNextWrite("data.json.bak", disk);

        const failure = yield* Effect.flip(data.save(after));
        expect(failure).toMatchObject({
          _tag: "PluginDataError",
          cause: disk,
        });
        expect(folder.files.get("data.json")).toBe(json(before));
      }),
  );

  it.effect("fails a load when data.json exists and cannot be read", () =>
    Effect.gen(function* () {
      const disk = new Error("EACCES: permission denied");
      const folder = pluginFolder({ "data.json": json(before) });
      folder.failNextRead("data.json", disk);

      const failure = yield* Effect.flip(Effect.asVoid(loadOf(folder)));
      expect(failure).toMatchObject({ _tag: "PluginDataError", cause: disk });
    }),
  );

  it.effect(
    "loads no data when a read of a data.json that does not exist fails with no ENOENT code",
    () =>
      Effect.gen(function* () {
        const folder = pluginFolder();
        folder.failNextRead("data.json", new Error("File not found"));

        const loaded = yield* loadOf(folder);
        expect(loaded).toBeNull();
      }),
  );
});

describe("testPluginData", () => {
  it.effect("keeps what was saved for the next load", () =>
    Effect.gen(function* () {
      const data = testPluginData({ version: 1 });

      yield* data.service.save({ version: 2 });
      const loadResult = yield* data.service.load;
      expect(loadResult).toEqual({ version: 2 });
      expect(data.store.saved).toEqual([{ version: 2 }]);
    }),
  );
});
