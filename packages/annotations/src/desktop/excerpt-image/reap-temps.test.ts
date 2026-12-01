import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

import { reapExcerptTemps } from "./reap-temps.ts";
import { excerptTempDirectory } from "./temp-store.ts";

let parent: string;
let directory: string;

beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), "zotlit-reap-excerpt-"));
  directory = excerptTempDirectory(parent);
  await mkdir(directory, { recursive: true });
});

afterEach(async () => {
  await rm(parent, { recursive: true, force: true });
});

const NOW = 1_000_000_000;

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

const entry = (name: string, seconds: number) =>
  Effect.gen(function* () {
    const path = join(directory, name);
    yield* Effect.promise(() => writeFile(path, "png"));
    yield* Effect.promise(() => utimes(path, NOW - seconds, NOW - seconds));
    yield* TestClock.setTime(NOW * 1000);
    return name;
  });

const names = Effect.promise(async () => (await readdir(directory)).sort());

layer(NodeFileSystem.layer)("reapExcerptTemps", (it) => {
  it.effect("evicts a PNG unused for seven days, keeping a recent one", () =>
    Effect.gen(function* () {
      yield* entry("old.png", 8 * DAY);
      yield* entry("recent.png", 6 * DAY);
      yield* reapExcerptTemps({ parent });
      const namesResult = yield* names;
      expect(namesResult).toEqual(["recent.png"]);
    }),
  );

  it.effect("evicts an abandoned write after an hour", () =>
    Effect.gen(function* () {
      yield* entry(".abandoned.part", 2 * HOUR);
      yield* entry(".writing.part", 0);
      yield* entry("kept.png", 2 * HOUR);
      yield* reapExcerptTemps({ parent });
      const namesResult = yield* names;
      expect(namesResult).toEqual([".writing.part", "kept.png"]);
    }),
  );

  it.effect("ages a kept PNG out once the Clock moves past its window", () =>
    Effect.gen(function* () {
      yield* entry("image.png", 6 * DAY);
      yield* reapExcerptTemps({ parent });
      const namesResult = yield* names;
      expect(namesResult).toEqual(["image.png"]);
      yield* TestClock.adjust("2 days");
      yield* reapExcerptTemps({ parent });
      const namesResult2 = yield* names;
      expect(namesResult2).toEqual([]);
    }),
  );

  it.effect("settles quietly before anything was published", () =>
    reapExcerptTemps({ parent: join(parent, "missing") }),
  );
});
