import { Effect } from "effect";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import { cloneMethod } from "@zotlit/obsidian-desktop/clone-file.ts";
import { hostAddon } from "@zotlit/search-tokenizer/libraries.ts";

import { prepareRead, snapshotSource } from "./read-source.ts";
async function timed<A>(run: () => Promise<A>): Promise<[number, A]> {
  const start = performance.now();
  const value = await run();
  return [Math.round((performance.now() - start) * 10) / 10, value];
}

function quickCheck(path: string): unknown {
  using sqlite = new DatabaseSync(path, { readOnly: true });
  return sqlite.prepare("PRAGMA quick_check").get();
}

const addon = hostAddon();
const clone = cloneMethod(
  addon === null
    ? { kind: "unsupported-platform", platform: process.platform }
    : { kind: "ready", library: addon },
);

export async function sample(source: string, work: string) {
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
          Effect.map(
            prepareRead("auto", source, { clone }),
            (read) => read.reflinked,
          ),
        ).pipe(Effect.provide(layerNodeFileSystemWith(() => ({})))),
      ),
    );
    const [quickCheckMs, verdict] = await timed(async () => quickCheck(copy));

    return {
      verdict,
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
