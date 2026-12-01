import { Effect } from "effect";
import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";

import { prepareRead, snapshotSource } from "./read-source.ts";

import {
  buildMeasureLibrary,
  writePristineZotero,
} from "#__fixtures__/measure-library.ts";
import { startWriter } from "#__fixtures__/zotero-writer-process.ts";

const MEASURE = process.env.ZOTLIT_CLONE_MEASURE === "1";
const WAL_BYTES = 5 * 1024 * 1024;

async function timed<A>(run: () => Promise<A>): Promise<[number, A]> {
  const start = performance.now();
  const value = await run();
  return [Math.round((performance.now() - start) * 10) / 10, value];
}

function quickCheck(path: string): unknown {
  using sqlite = new DatabaseSync(path, { readOnly: true });
  return sqlite.prepare("PRAGMA quick_check").get();
}

async function sample(source: string, work: string) {
  const dir = await mkdtemp(join(work, "sample-"));
  try {
    const [snapshotSourceMs] = await timed(() =>
      Effect.runPromise(snapshotSource(source)),
    );
    const copy = join(dir, "zotero.sqlite");
    const [copyFileMs] = await timed(async () => {
      await copyFile(source, copy);
      if (existsSync(`${source}-wal`))
        await copyFile(`${source}-wal`, `${copy}-wal`);
    });
    const [prepareReadAutoMs, reflinked] = await timed(() =>
      Effect.runPromise(
        Effect.scoped(
          Effect.map(prepareRead("auto", source), (read) => read.reflinked),
        ).pipe(Effect.provide(layerNodeFileSystemWith(() => ({})))),
      ),
    );
    const [quickCheckMs, verdict] = await timed(async () => quickCheck(copy));
    expect(verdict).toEqual({ quick_check: "ok" });
    return {
      snapshotSourceMs,
      copyFileMs,
      prepareReadAutoMs,
      reflinked,
      quickCheckMs,
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe.runIf(MEASURE)("clone times", () => {
  it("times each pass of a refresh at 50,000 and 100,000 items", async () => {
    const kept = process.env.ZOTLIT_CLONE_MEASURE_DIR;
    const work =
      kept ?? (await mkdtemp(join(tmpdir(), "zotlit-clone-measure-")));
    await mkdir(work, { recursive: true });
    const pristine = join(work, "pristine.sqlite");
    if (!existsSync(pristine)) writePristineZotero(pristine);
    const libraries: Record<string, string> = {};
    for (const items of [50_000, 100_000]) {
      const path = join(work, `zotero-${items}.sqlite`);
      if (!existsSync(path)) buildMeasureLibrary(pristine, path, items);
      libraries[`${items}`] = path;
    }
    const walDir = await mkdtemp(join(work, "wal-"));
    const walLibrary = join(walDir, "zotero.sqlite");
    await copyFile(libraries["100000"]!, walLibrary);
    const writer = await startWriter(walLibrary, "zotero10");
    try {
      while ((await stat(`${walLibrary}-wal`)).size < WAL_BYTES)
        await writer.send({ op: "update" });
      const rows = [];
      for (const [name, path] of [
        ...Object.entries(libraries),
        ["100000+wal", walLibrary] as const,
      ])
        rows.push({
          library: name,
          bytes: (await stat(path)).size,
          walBytes: existsSync(`${path}-wal`)
            ? (await stat(`${path}-wal`)).size
            : 0,
          ...(await sample(path, work)),
        });
      const line = JSON.stringify({
        cpus: cpus().length,
        cpuModel: cpus()[0]?.model,
        image:
          `${process.env.ImageOS ?? ""} ${process.env.ImageVersion ?? ""}`.trim(),
        node: process.version,
        rows,
      });
      const target = process.env.ZOTLIT_CLONE_MEASURE_REPORT;
      if (target) await writeFile(target, `${line}\n`, { flag: "a" });
    } finally {
      await writer.close();
      await rm(kept ? walDir : work, { recursive: true, force: true });
    }
  }, 600_000);
});
