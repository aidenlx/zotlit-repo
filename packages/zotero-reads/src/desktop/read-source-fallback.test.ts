import type { ConfiguredReadMode } from "#contract/rpc.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { Effect } from "effect";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import {
  cloneByCopy,
  NO_ADDON,
  refusedClone,
} from "@zotlit/obsidian-desktop/__fixtures__/clone-file.ts";

import type { PreparedRead } from "./read-source.ts";
import { buildSqliteUri, prepareRead } from "./read-source.ts";

function inspectPrepared<A>(
  preparation: ReturnType<typeof prepareRead>,
  inspect: (prepared: PreparedRead) => A,
): Promise<A> {
  return Effect.runPromise(
    Effect.scoped(
      Effect.map(preparation, (prepared) => inspect(prepared)),
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  );
}

const prepareRefused = (mode: ConfiguredReadMode, source: string) =>
  prepareRead(mode, source, { clone: refusedClone });

async function createFixture(): Promise<
  AsyncDisposable & { source: string; sqlite: DatabaseSync }
> {
  await using stack = new AsyncDisposableStack();
  const dir = await mkdtemp(join(tmpdir(), "zotlit-read-fallback-test-"));
  stack.defer(() => rm(dir, { recursive: true, force: true }));
  const source = join(dir, "zotero.sqlite");
  const sqlite = stack.use(new DatabaseSync(source));
  sqlite.exec("CREATE TABLE fixture (value TEXT NOT NULL)");
  const cleanup = stack.move();
  return {
    source,
    sqlite,
    async [Symbol.asyncDispose]() {
      await cleanup[Symbol.asyncDispose]();
    },
  };
}

describe("Auto with a clone that works", () => {
  it("shows a committed row that is only in the WAL", async () => {
    await using fixture = await createFixture();
    const { source, sqlite } = fixture;
    sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO fixture VALUES ('committed in WAL');
    `);

    await inspectPrepared(
      prepareRead("auto", source, { clone: cloneByCopy }),
      (prepared) => {
        using snapshot = new DatabaseSync(
          buildSqliteUri(prepared.path, prepared.uriOptions),
          { readOnly: true },
        );

        expect(snapshot.prepare("SELECT value FROM fixture").all()).toEqual([
          { value: "committed in WAL" },
        ]);
      },
    );
  });
});

describe("reflink fallback reasons", () => {
  it("keeps committed WAL rows in the verified copy fallback", async () => {
    await using fixture = await createFixture();
    const { source, sqlite } = fixture;
    sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO fixture VALUES ('committed in WAL');
    `);

    await inspectPrepared(prepareRefused("reflink", source), (prepared) => {
      using snapshot = new DatabaseSync(prepared.path, {
        readOnly: true,
      });

      expect(prepared.path).not.toBe(source);
      expect(prepared.effectiveMode).toBe("copy");
      expect(prepared.uriOptions).toEqual({ mode: "ro" });
      expect(prepared.fallbackReason).toEqual(NO_ADDON);
      expect(snapshot.prepare("SELECT value FROM fixture").get()).toEqual({
        value: "committed in WAL",
      });
    });
  });

  it("falls back from Auto to Immutable Source when reflinks are unsupported", async () => {
    await using fixture = await createFixture();
    const { source } = fixture;

    await inspectPrepared(prepareRefused("auto", source), (prepared) => {
      expect(prepared.path).not.toBe(source);
      expect(prepared.effectiveMode).toBe("immutable");
      expect(prepared.uriOptions).toEqual({ mode: "ro", immutable: true });
      expect(prepared.fallbackReason).toEqual(NO_ADDON);
    });
  });

  it("names the unreplayed WAL and the cause of the clone refusal when Auto falls back to Immutable Source", async () => {
    await using fixture = await createFixture();
    const { source, sqlite } = fixture;
    sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA wal_autocheckpoint = 0;
      PRAGMA wal_checkpoint(TRUNCATE);
      INSERT INTO fixture VALUES ('committed in WAL');
    `);

    await inspectPrepared(prepareRefused("auto", source), (prepared) => {
      using snapshot = new DatabaseSync(prepared.path, { readOnly: true });

      expect(prepared.effectiveMode).toBe("immutable");
      expect(prepared.fallbackReason).toEqual({
        reason: "wal-not-replayed",
        clone: NO_ADDON,
      });
      expect(snapshot.prepare("SELECT value FROM fixture").all()).toEqual([]);
    });
  });

  it("reports an unsupported explicit reflink when no WAL is skipped", async () => {
    await using fixture = await createFixture();
    const { source } = fixture;
    await inspectPrepared(prepareRefused("reflink", source), (prepared) => {
      expect(prepared.path).not.toBe(source);
      expect(prepared.effectiveMode).toBe("copy");
      expect(prepared.fallbackReason).toEqual(NO_ADDON);
    });
  });

  it("uses a verified main-file copy for an explicit immutable read", async () => {
    await using fixture = await createFixture();
    const { source } = fixture;
    await inspectPrepared(prepareRefused("immutable", source), (prepared) => {
      expect(prepared.path).not.toBe(source);
      expect(prepared.effectiveMode).toBe("immutable");
      expect(prepared.uriOptions).toEqual({ mode: "ro", immutable: true });
    });
  });
});
