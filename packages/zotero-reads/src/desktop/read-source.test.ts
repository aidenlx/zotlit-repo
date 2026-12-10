import type { DbUnavailable } from "#contract/rpc.ts";
import type { FileSystem, Scope } from "effect";
import { Effect, PlatformError } from "effect";
import {
  appendFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { regex } from "@zotlit/config/regex";
import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import { ZOTERO_DB_READ_PARENT_DIRNAME } from "@zotlit/plugin-kernel/constants.ts";
import { nodeFileSystemCall } from "@zotlit/plugin-kernel/errno.ts";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import type { PreparedRead } from "./read-source.ts";
import { checkClone, prepareRead } from "./read-source.ts";
import { verifySnapshotInProcess } from "./snapshot-integrity-check.ts";

const otherVolume = vi.hoisted(() => ({ path: "" }));
const mkdirFault = vi.hoisted(() => ({ path: "" }));
const frozenTimes = vi.hoisted(() => new Set<string>());
const statSignal = vi.hoisted(() => ({
  path: "",
  calls: 0,
  run: (_call: number) => {},
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const freeze = <S>(path: string, stats: S): S =>
    frozenTimes.has(path)
      ? (Object.assign(stats as object, { mtimeNs: 0n, ctimeNs: 0n }) as S)
      : stats;
  return {
    ...actual,
    async open(...args: Parameters<typeof actual.open>) {
      const handle = await actual.open(...args);
      const path = String(args[0]);
      const stat = handle.stat.bind(handle) as (options: {
        bigint: true;
      }) => Promise<unknown>;
      return Object.assign(handle, {
        stat: async (options: { bigint: true }) =>
          freeze(path, await stat(options)),
      });
    },
    async stat(...args: Parameters<typeof actual.stat>) {
      if (frozenTimes.has(String(args[0])))
        return freeze(String(args[0]), await actual.stat(...args));
      if (String(args[0]) === otherVolume.path) {
        const stats = await actual.stat(args[0], { bigint: true });
        return Object.assign(stats, { dev: stats.dev + 1n });
      }
      if (String(args[0]) === statSignal.path) {
        statSignal.calls += 1;
        try {
          return await actual.stat(...args);
        } finally {
          statSignal.run(statSignal.calls);
        }
      }
      return actual.stat(...args);
    },
  };
});

const journalMagic = Buffer.from([
  0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7,
]);
let copyFile: typeof import("node:fs/promises").copyFile;

const testFileSystem = layerNodeFileSystemWith((fs) => ({
  copyFile: (from, to) =>
    nodeFileSystemCall("copyFile", to, () => copyFile(from, to)),
  makeDirectory: (path, options) =>
    path === mkdirFault.path
      ? Effect.fail(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "makeDirectory",
            pathOrDescriptor: path,
          }),
        )
      : fs.makeDirectory(path, options),
}));

let dir: string;
let source: string;

beforeEach(async () => {
  const { copyFile: realCopyFile } =
    await vi.importActual<typeof import("node:fs/promises")>(
      "node:fs/promises",
    );
  copyFile = realCopyFile;
  otherVolume.path = "";
  mkdirFault.path = "";
  frozenTimes.clear();
  statSignal.path = "";
  statSignal.calls = 0;
  statSignal.run = (_call) => {};
  dir = await mkdtemp(join(tmpdir(), "zotlit-read-parent-place-"));
  const temp = join(dir, "temp");
  await mkdir(temp);
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, temp);
  source = join(dir, "zotero.sqlite");
  using sqlite = new DatabaseSync(source);
  sqlite.exec("CREATE TABLE fixture (value TEXT NOT NULL)");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  otherVolume.path = "";
  mkdirFault.path = "";
  statSignal.path = "";
  statSignal.calls = 0;
  statSignal.run = (_call) => {};
  await rm(dir, { recursive: true, force: true });
});

function onAnotherVolume(): void {
  otherVolume.path = dirname(source);
}

function inspectPrepared<A>(
  preparation: ReturnType<typeof prepareRead>,
  inspect: (prepared: PreparedRead) => A,
): Promise<A> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.map(preparation, (prepared) => inspect(prepared)),
    ).pipe(Effect.provide(testFileSystem)),
  );
}

function runPrepared<A>(
  preparation: Effect.Effect<
    A,
    DbUnavailable,
    Scope.Scope | FileSystem.FileSystem
  >,
) {
  return Effect.runPromise(
    Effect.scoped(preparation).pipe(Effect.provide(testFileSystem)),
  );
}

describe("prepareRead placement", () => {
  it("creates the snapshot beside a database on another volume", async () => {
    const diverted = join(dir, ZOTERO_DB_READ_PARENT_DIRNAME);
    onAnotherVolume();

    await inspectPrepared(prepareRead("copy", source), (prepared) =>
      expect(dirname(dirname(prepared.path))).toBe(diverted),
    );
  });

  it("creates the snapshot in the temp folder for a database on its volume", async () => {
    await inspectPrepared(prepareRead("copy", source), (prepared) =>
      expect(dirname(dirname(prepared.path))).toBe(tmpdir()),
    );
  });

  it("names the snapshot dir with this process and the owner it is given", async () => {
    await inspectPrepared(
      prepareRead("copy", source, { owner: "0123456789ab" }),
      (prepared) =>
        expect(basename(dirname(prepared.path))).toMatch(
          regex(
            `^zotlit-db-${RegExp.escape(String(process.pid))}-0123456789ab-[^-]+$`,
          ),
        ),
    );
  });

  it("propagates a failure that is not the parent's, leaving it untried", async () => {
    onAnotherVolume();
    await rm(source);

    await expect(
      runPrepared(prepareRead("copy", source)),
    ).rejects.toMatchObject({
      _tag: "DbUnavailable",
      message: stringContaining("ENOENT"),
    });
    expect(await readdir(tmpdir())).toEqual([]);
  });

  it("falls back when the preferred parent runs out of space mid-copy", async () => {
    const diverted = join(dir, ZOTERO_DB_READ_PARENT_DIRNAME);
    onAnotherVolume();
    const real = copyFile;
    copyFile = async (from, to, mode) => {
      if (String(to).startsWith(diverted)) {
        throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
      }
      await real(from, to, mode);
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) =>
      expect(dirname(dirname(prepared.path))).toBe(tmpdir()),
    );
  });

  it("falls back to the next parent when the preferred one refuses writes", async () => {
    const preferred = join(dir, ZOTERO_DB_READ_PARENT_DIRNAME);
    onAnotherVolume();
    mkdirFault.path = preferred;

    await inspectPrepared(prepareRead("copy", source), (prepared) =>
      expect(dirname(dirname(prepared.path))).toBe(tmpdir()),
    );
  });
});

describe("prepareRead consistency guard", () => {
  it("serves a stable snapshot that fails the quick check, and checkClone rejects it", async () => {
    const parent = tmpdir();
    {
      using sqlite = new DatabaseSync(source, { defensive: false });
      sqlite.exec(`
        CREATE TABLE checked (value INTEGER);
        INSERT INTO checked VALUES (NULL);
        PRAGMA writable_schema = ON;
        UPDATE sqlite_schema
          SET sql = 'CREATE TABLE checked (value INTEGER NOT NULL)'
          WHERE name = 'checked';
      `);
    }
    await expect(
      runPrepared(
        Effect.flatMap(prepareRead("copy", source), (prepared) =>
          checkClone(prepared, verifySnapshotInProcess),
        ),
      ),
    ).rejects.toMatchObject({
      _tag: "DbUnavailable",
      message: "SQLite rejected the database read snapshot",
    });
    expect(await readdir(parent)).toEqual([]);
  });

  it("reads a committed exclusive-lock database with an invalidated journal", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA locking_mode = EXCLUSIVE;
      PRAGMA journal_mode = DELETE;
      CREATE TABLE entries (value TEXT NOT NULL);
      INSERT INTO entries VALUES ('committed');
    `);

    const journal = await readFile(`${source}-journal`);
    expect(journal.byteLength).toBeGreaterThan(512);
    expect(journal.subarray(0, journalMagic.byteLength)).not.toEqual(
      journalMagic,
    );
    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "committed",
      });
    });
  });

  it("retries when the acquired main file differs from the stable source", async () => {
    const real = copyFile;
    let corrupted = false;
    copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      if (from === source && !corrupted) {
        corrupted = true;
        await appendFile(to, "torn destination");
      }
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(corrupted).toBe(true);
      expect(clone.prepare("PRAGMA integrity_check").get()).toEqual({
        integrity_check: "ok",
      });
    });
  });

  it("waits for an active rollback-journal transaction to roll back", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA cache_size = 1;
      CREATE TABLE entries (value TEXT NOT NULL, padding BLOB NOT NULL);
      INSERT INTO entries VALUES ('committed', randomblob(4096));
      BEGIN IMMEDIATE;
      UPDATE entries SET value = 'uncommitted', padding = randomblob(4096);
    `);
    expect(
      (await readFile(`${source}-journal`)).subarray(
        0,
        journalMagic.byteLength,
      ),
    ).toEqual(journalMagic);
    statSignal.path = `${source}-journal`;
    statSignal.run = (call) => {
      if (call === 2) sqlite.exec("ROLLBACK");
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(statSignal.calls).toBeGreaterThanOrEqual(2);
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "committed",
      });
    });
  });

  it("rejects a rollback transaction bracketed inside source fingerprinting", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE entries (value TEXT NOT NULL);
      INSERT INTO entries VALUES ('committed');
    `);
    statSignal.path = `${source}-journal`;
    statSignal.run = (call) => {
      if (call === 2) {
        sqlite.exec(`
          BEGIN IMMEDIATE;
          UPDATE entries SET value = 'uncommitted';
        `);
      }
      if (call === 4) sqlite.exec("ROLLBACK");
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(statSignal.calls).toBeGreaterThanOrEqual(4);
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "committed",
      });
    });
  });

  it("retries when a rollback-journal commit lands during the main copy", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE entries (value TEXT NOT NULL);
      INSERT INTO entries VALUES ('one');
    `);
    const real = copyFile;
    let commitInjected = false;
    copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      if (from === source && !commitInjected) {
        commitInjected = true;
        sqlite.exec("UPDATE entries SET value = 'two'");
      }
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "two",
      });
    });
  });

  it("retries when a Zotero 9 commit of equal size lands during the copy", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA page_size = 32768;
      PRAGMA locking_mode = EXCLUSIVE;
      CREATE TABLE entries (value TEXT NOT NULL);
      INSERT INTO entries VALUES ('one');
    `);
    frozenTimes.add(source);
    frozenTimes.add(`${source}-journal`);
    const real = copyFile;
    let commitInjected = false;
    copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      if (from === source && !commitInjected) {
        commitInjected = true;
        sqlite.exec("UPDATE entries SET value = 'two'");
      }
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(commitInjected).toBe(true);
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "two",
      });
    });
  });

  it("retries when a commit with normal locking during the copy leaves the timestamps equal", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA journal_mode = DELETE;
      CREATE TABLE entries (value TEXT NOT NULL);
      INSERT INTO entries VALUES ('one');
    `);
    frozenTimes.add(source);
    const real = copyFile;
    let commitInjected = false;
    copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      if (from === source && !commitInjected) {
        commitInjected = true;
        sqlite.exec("UPDATE entries SET value = 'two'");
      }
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "two",
      });
    });
  });

  it("retries when the WAL generation resets during its copy", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE entries (value TEXT NOT NULL);
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO entries VALUES ('one');
    `);
    const real = copyFile;
    let resetInjected = false;
    copyFile = async (from, to, mode) => {
      await real(from, to, mode);
      if (from === `${source}-wal` && !resetInjected) {
        resetInjected = true;
        sqlite.exec(`
          PRAGMA wal_checkpoint(TRUNCATE);
          UPDATE entries SET value = 'two';
        `);
      }
    };

    await inspectPrepared(prepareRead("copy", source), (prepared) => {
      using clone = new DatabaseSync(prepared.path, { readOnly: true });
      expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
        value: "two",
      });
    });
  });

  it("leaves the source bytes unchanged while acquiring a committed WAL view", async () => {
    await rm(source);
    using sqlite = new DatabaseSync(source);
    sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      CREATE TABLE entries (value TEXT NOT NULL);
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO entries VALUES ('committed in WAL');
    `);
    const before = {
      main: await readFile(source),
      wal: await readFile(`${source}-wal`),
    };

    const after = await inspectPrepared(
      prepareRead("copy", source),
      (prepared) => {
        using clone = new DatabaseSync(prepared.path, { readOnly: true });
        expect(clone.prepare("SELECT value FROM entries").get()).toEqual({
          value: "committed in WAL",
        });
        return {
          main: readFile(source),
          wal: readFile(`${source}-wal`),
        };
      },
    );
    expect({
      main: await after.main,
      wal: await after.wal,
    }).toEqual(before);
  });
});
