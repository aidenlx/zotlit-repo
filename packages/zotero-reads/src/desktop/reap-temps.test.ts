import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { layer } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect } from "vitest";

import {
  ZOTERO_DB_READ_PARENT_DIRNAME,
  ZOTERO_DB_READ_TEMP_PREFIX,
} from "@zotlit/plugin-kernel/constants.ts";

import {
  reapReadClones,
  reapWorkerClones,
  reapWorkerSnapshots,
} from "./reap-temps.ts";

let parent: string;

beforeEach(async () => {
  parent = await mkdtemp(join(tmpdir(), "zotlit-reap-clones-"));
});

afterEach(async () => {
  await rm(parent, { recursive: true, force: true });
});

async function readClone(
  pid: number,
  owner?: string,
  directory = parent,
): Promise<string> {
  const name = `${ZOTERO_DB_READ_TEMP_PREFIX}${pid}-${owner ? `${owner}-` : ""}aBcDeF`;
  await mkdir(join(directory, name), { recursive: true });
  await writeFile(join(directory, name, "zotero.sqlite"), "db");
  return name;
}

async function names(): Promise<string[]> {
  return (await readdir(parent)).sort();
}

const DEAD_PID = 4_194_305;

layer(NodeFileSystem.layer)("reapReadClones", (it) => {
  it.effect("removes a clone owned by a dead process, with its contents", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => readClone(DEAD_PID));
      yield* reapReadClones({ parent });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([]);
    }),
  );

  it.effect("keeps a clone owned by this process", () =>
    Effect.gen(function* () {
      const own = yield* Effect.promise(() => readClone(process.pid));
      yield* reapReadClones({ parent });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([own]);
    }),
  );

  it.effect("keeps a clone owned by another live process", () =>
    Effect.gen(function* () {
      const other = yield* Effect.promise(() => readClone(process.ppid));
      yield* reapReadClones({ parent });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([other]);
    }),
  );

  it.effect("keeps entries carrying no owner tag it recognizes", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => mkdir(join(parent, "unrelated-dir")));
      yield* Effect.promise(() =>
        writeFile(join(parent, `${ZOTERO_DB_READ_TEMP_PREFIX}notapid`), "x"),
      );
      yield* Effect.promise(() =>
        writeFile(join(parent, `${ZOTERO_DB_READ_TEMP_PREFIX}-0-x`), "x"),
      );
      yield* reapReadClones({ parent });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([
        "unrelated-dir",
        `${ZOTERO_DB_READ_TEMP_PREFIX}-0-x`,
        `${ZOTERO_DB_READ_TEMP_PREFIX}notapid`,
      ]);
    }),
  );

  it.effect("sweeps the snapshot parent beside the database the same way", () =>
    Effect.gen(function* () {
      const beside = join(parent, ZOTERO_DB_READ_PARENT_DIRNAME);
      yield* Effect.promise(() => mkdir(beside));
      yield* Effect.promise(() =>
        mkdir(join(beside, `${ZOTERO_DB_READ_TEMP_PREFIX}${DEAD_PID}-aBcDeF`)),
      );
      const own = `${ZOTERO_DB_READ_TEMP_PREFIX}${process.pid}-aBcDeF`;
      yield* Effect.promise(() => mkdir(join(beside, own)));
      yield* reapReadClones({ parent: beside });
      const readdirResult = yield* Effect.promise(() => readdir(beside));
      expect(readdirResult).toEqual([own]);
    }),
  );

  it.effect("removes a dead process's clone that names its worker", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => readClone(DEAD_PID, "0123456789ab"));
      yield* reapReadClones({ parent });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([]);
    }),
  );

  it.effect("leaves every clone in place when interrupted before it runs", () =>
    Effect.gen(function* () {
      const dead = yield* Effect.promise(() => readClone(DEAD_PID));
      const reap = yield* Effect.forkChild(reapReadClones({ parent }), {
        startImmediately: false,
      });
      yield* Fiber.interrupt(reap);
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([dead]);
    }),
  );
});

layer(NodeFileSystem.layer)("reapWorkerClones", (it) => {
  const DEAD_WORKER = "0123456789ab";
  const LIVE_WORKER = "ba9876543210";

  it.effect("removes the clones the named worker left, in every parent", () =>
    Effect.gen(function* () {
      const beside = join(parent, ZOTERO_DB_READ_PARENT_DIRNAME);
      yield* Effect.promise(() => readClone(process.pid, DEAD_WORKER));
      yield* Effect.promise(() => readClone(process.pid, DEAD_WORKER, beside));
      yield* reapWorkerClones({
        owner: DEAD_WORKER,
        parents: [parent, beside],
      });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([ZOTERO_DB_READ_PARENT_DIRNAME]);
      const readdirResult = yield* Effect.promise(() => readdir(beside));
      expect(readdirResult).toEqual([]);
    }),
  );

  it.effect("keeps the clone of another worker in this process", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => readClone(process.pid, DEAD_WORKER));
      const live = yield* Effect.promise(() =>
        readClone(process.pid, LIVE_WORKER),
      );
      yield* reapWorkerClones({
        owner: DEAD_WORKER,
        parents: [parent],
      });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([live]);
    }),
  );

  it.effect(
    "keeps clones that name no worker, and entries it does not recognize",
    () =>
      Effect.gen(function* () {
        const untagged = yield* Effect.promise(() => readClone(process.pid));
        yield* Effect.promise(() =>
          writeFile(join(parent, `${DEAD_WORKER}-aBcDeF`), "x"),
        );
        yield* Effect.promise(() =>
          writeFile(
            join(
              parent,
              `${ZOTERO_DB_READ_TEMP_PREFIX}notapid-${DEAD_WORKER}-x`,
            ),
            "x",
          ),
        );
        yield* reapWorkerClones({
          owner: DEAD_WORKER,
          parents: [parent],
        });
        const namesResult = yield* Effect.promise(() => names());
        expect(namesResult).toEqual(
          [
            untagged,
            `${DEAD_WORKER}-aBcDeF`,
            `${ZOTERO_DB_READ_TEMP_PREFIX}notapid-${DEAD_WORKER}-x`,
          ].sort(),
        );
      }),
  );

  it.effect(
    "removes a closed connection's clones beside each database it read",
    () =>
      Effect.gen(function* () {
        const moved = join(parent, "moved");
        const besides = [parent, moved].map((directory) =>
          join(directory, ZOTERO_DB_READ_PARENT_DIRNAME),
        );
        for (const beside of besides)
          yield* Effect.promise(() =>
            readClone(process.pid, DEAD_WORKER, beside),
          );
        const live = yield* Effect.promise(() =>
          readClone(process.pid, LIVE_WORKER, besides[0]),
        );
        yield* reapWorkerSnapshots({
          owner: DEAD_WORKER,
          databasePaths: [
            join(parent, "zotero.sqlite"),
            join(moved, "zotero.sqlite"),
          ],
        });
        const readdirResult = yield* Effect.promise(() => readdir(besides[0]!));
        expect(readdirResult).toEqual([live]);
        const readdirResult2 = yield* Effect.promise(() =>
          readdir(besides[1]!),
        );
        expect(readdirResult2).toEqual([]);
      }),
  );

  it.effect("settles when a parent is absent", () =>
    Effect.gen(function* () {
      yield* Effect.promise(() => readClone(process.pid, DEAD_WORKER));
      yield* reapWorkerClones({
        owner: DEAD_WORKER,
        parents: [join(parent, "absent"), parent],
      });
      const namesResult = yield* Effect.promise(() => names());
      expect(namesResult).toEqual([]);
    }),
  );
});
