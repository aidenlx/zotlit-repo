import type { ReplicaPlace } from "#__fixtures__/replica-store-suite.ts";
import type { ReplicaHandle } from "#worker/replica-driver.ts";
import {
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { afterAll, describe, expect, it, onTestFinished } from "vitest";

import { describeDriverConformance } from "@zotlit/sqlite/__fixtures__/conformance";
import type { ConformanceConnection } from "@zotlit/sqlite/__fixtures__/conformance";

import { nodeReplicaDriver } from "./replica-driver-node.ts";

import { describeReplicaStore } from "#__fixtures__/replica-store-suite.ts";
import {
  REPLICA_CACHE_BYTES,
  REPLICA_PAGE_SIZE,
  REPLICA_TEMP_CACHE_BYTES,
} from "#worker/replica-driver.ts";

const root = mkdtempSync(join(tmpdir(), "zotlit-replica-node-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let folders = 0;
const nextFolder = () => join(root, `replica-${++folders}`);

function connection(handle: ReplicaHandle): ConformanceConnection {
  return { db: handle.db, [Symbol.dispose]: () => handle.close() };
}

describeDriverConformance("the node:sqlite replica driver", {
  open: (setup) => {
    const handle = nodeReplicaDriver(nextFolder()).open("conformance.sqlite");
    handle.exec(setup);
    return connection(handle);
  },
  openReadOnly: (setup) => {
    const handle = nodeReplicaDriver(nextFolder()).open("conformance.sqlite");
    handle.exec(setup);
    handle.exec("pragma query_only = on");
    return connection(handle);
  },
});

describeReplicaStore("the node:sqlite driver on a file", {
  place: async () => {
    const folder = nextFolder();
    const place: ReplicaPlace = {
      driver: async () => nodeReplicaDriver(folder),
      leaveSidecars: (file) => {
        for (const name of [`${file}-journal`, `${file}-wal`])
          writeFileSync(join(folder, name), "leftover");
      },
      exists: (file) => existsSync(join(folder, file)),
      stopsInside: async (file, write) => {
        const worker = await applyingWorker(folder, { file, write });
        await worker.terminate();
        return place;
      },
    };
    return place;
  },
  applyMaintenanceStatements: 3,
});

const FILE = "zotero-replica.sqlite";
const JOURNAL_LIMIT = 4 * 1024 * 1024;

const bodies = (handle: ReplicaHandle) =>
  handle.db
    .all<{ body: string }>("select body from notes order by id")
    .map((row) => row.body);

function committedReplica(folder: string): void {
  const handle = nodeReplicaDriver(folder).open(FILE);
  handle.exec("create table notes (id integer primary key, body text)");
  handle.exec("insert into notes (body) values ('committed')");
  handle.close();
}

function openInTest(folder: string): ReplicaHandle {
  const handle = nodeReplicaDriver(folder).open(FILE);
  onTestFinished(() => handle.close());
  return handle;
}

function applyingWorker(
  folder: string,
  {
    file = FILE,
    write = "insert into notes (body) values ('unfinished')",
  }: { readonly file?: string; readonly write?: string } = {},
): Promise<Worker> {
  const worker = new Worker(
    new URL("../__fixtures__/replica-apply-worker.ts", import.meta.url),
    { workerData: { folder, file, write } },
  );
  onTestFinished(async () => {
    await worker.terminate();
  });
  return new Promise((resolve, reject) => {
    worker.once("message", () => resolve(worker));
    worker.once("error", reject);
  });
}

describe("the node:sqlite replica driver", () => {
  it("gives a new file pages of the replica size and the cache of the replica in bytes", () => {
    using conn = connection(nodeReplicaDriver(nextFolder()).open(FILE));
    conn.db.run("create table notes (id integer primary key)");
    expect(conn.db.get("pragma temp_store")).toEqual({ temp_store: 1 });
    expect(conn.db.get("pragma page_size")).toEqual({
      page_size: REPLICA_PAGE_SIZE,
    });
    expect(conn.db.get("pragma main.cache_size")).toEqual({
      cache_size: -REPLICA_CACHE_BYTES / 1024,
    });
    expect(conn.db.get("pragma temp.cache_size")).toEqual({
      cache_size: -REPLICA_TEMP_CACHE_BYTES / 1024,
    });
  });
  it("holds the file for one connection from its open, before any write", () => {
    const folder = nextFolder();
    committedReplica(folder);
    const first = nodeReplicaDriver(folder).open(FILE);
    try {
      expect(() => nodeReplicaDriver(folder).open(FILE)).toThrow(
        /database is locked/,
      );
    } finally {
      first.close();
    }
    const next = openInTest(folder);
    expect(bodies(next)).toEqual(["committed"]);
  });

  it("lets the next Worker open the file with the old state complete after a Worker stops during an apply", async () => {
    const folder = nextFolder();
    committedReplica(folder);
    const worker = await applyingWorker(folder);
    expect(() => nodeReplicaDriver(folder).open(FILE)).toThrow(
      /database is locked/,
    );
    expect(await worker.terminate()).toBe(1);
    const next = openInTest(folder);
    expect(bodies(next)).toEqual(["committed"]);
  });

  it("copies the applied pages into the database at the checkpoint after publication", () => {
    const folder = nextFolder();
    committedReplica(folder);
    const handle = openInTest(folder);
    const cacheBytes =
      -handle.db.get<{ cache_size: number }>("pragma cache_size")!.cache_size *
      1024;
    const rows = Math.ceil((2 * Math.max(cacheBytes, JOURNAL_LIMIT)) / 1_000);
    handle.exec("begin immediate");
    for (let row = 0; row < rows; row++)
      handle.db.run(`insert into notes (body) values ('${"x".repeat(1_000)}')`);
    expect(statSync(join(folder, `${FILE}-wal`)).size).toBeGreaterThan(
      JOURNAL_LIMIT,
    );
    const before = statSync(join(folder, FILE)).size;
    handle.commitApply();
    expect(statSync(join(folder, FILE)).size).toBe(before);
    handle.checkpoint();
    expect(statSync(join(folder, FILE)).size).toBeGreaterThan(before);
    expect(statSync(join(folder, `${FILE}-wal`)).size).toBe(0);
  });

  it("creates the folder of the replica", () => {
    const folder = join(nextFolder(), "zotlit", "vault-id");
    nodeReplicaDriver(folder).open(FILE).close();
    expect(existsSync(join(folder, FILE))).toBe(true);
  });
});
