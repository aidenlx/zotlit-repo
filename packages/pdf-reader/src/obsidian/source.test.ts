import {
  chmod,
  mkdtemp,
  open,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { vaultSource } from "#/obsidian/source.ts";

const BYTES = Uint8Array.from({ length: 300_000 }, (_, index) => index % 251);

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "vault-source-"));
  await writeFile(join(folder, "book.pdf"), BYTES);
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

async function vaultFile(path = "book.pdf") {
  const { size, mtimeMs } = await stat(join(folder, path));
  return {
    path,
    name: path,
    stat: { size, mtime: Math.round(mtimeMs), ctime: 0 },
  };
}

function vault(file: { path: string }, adapter: object) {
  const listeners = new Set<(changed: unknown) => void>();
  const reconciled: string[] = [];
  const app = {
    vault: {
      adapter,
      readBinary: async () => BYTES.slice().buffer,
      on: (_event: "modify", listener: (changed: unknown) => void) => {
        listeners.add(listener);
        return listener;
      },
      offref: (listener: (changed: unknown) => void) => {
        listeners.delete(listener);
      },
    },
  };
  return {
    app: app as never,
    file: file as never,
    reconciled,
    modify: (changed: unknown) => {
      for (const listener of listeners) listener(changed);
    },
    listeners,
  };
}

function desktop(reconciled: string[]) {
  return {
    fsPromises: { open },
    getFullPath: (path: string) => join(folder, path),
    reconcileInternalFile: async (path: string) => {
      reconciled.push(path);
    },
  };
}

const signal = new AbortController().signal;

describe("vaultSource on desktop", () => {
  it("reads each range of the file on disk, and only that range", async () => {
    const reconciled: string[] = [];
    const { app, file } = vault(await vaultFile(), desktop(reconciled));
    const source = vaultSource(app, file);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");

    expect(source.size).toBe(BYTES.length);
    expect(await source.read(0, 1024, signal)).toEqual(BYTES.slice(0, 1024));
    expect(await source.read(BYTES.length - 10_000, 10_000, signal)).toEqual(
      BYTES.slice(-10_000),
    );
    expect(reconciled).toEqual([]);
  });

  it("refuses a read as changed when the file on disk is not the one Obsidian knows, and asks Obsidian to stat it again", async () => {
    const reconciled: string[] = [];
    const known = await vaultFile();
    const { app, file } = vault(known, desktop(reconciled));
    const source = vaultSource(app, file);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    const later = (known.stat.mtime + 60_000) / 1000;
    await utimes(join(folder, "book.pdf"), later, later);

    await expect(source.read(0, 1024, signal)).rejects.toMatchObject({
      reason: "changed",
    });
    expect(reconciled).toEqual(["book.pdf"]);

    Object.assign(known, await vaultFile());
    expect(await source.read(0, 1024, signal)).toEqual(BYTES.slice(0, 1024));
  });

  it("refuses a read as changed when the file is shorter than the range", async () => {
    const reconciled: string[] = [];
    const known = await vaultFile();
    const { app, file } = vault(known, desktop(reconciled));
    const source = vaultSource(app, file);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    known.stat.size = BYTES.length + 100;

    await expect(
      source.read(BYTES.length - 50, 150, signal),
    ).rejects.toMatchObject({ reason: "changed" });
  });

  it.skipIf(process.getuid?.() === 0)(
    "fails a read with the file system's error, not as changed, when the file can no longer be opened",
    async () => {
      const { app, file } = vault(await vaultFile(), desktop([]));
      const source = vaultSource(app, file);
      if (source.kind !== "ranged") throw new Error("expected a ranged source");
      await chmod(join(folder, "book.pdf"), 0o000);
      try {
        const failure: unknown = await source.read(0, 1024, signal).then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toMatchObject({ code: "EACCES" });
        expect(failure).not.toHaveProperty("reason");
      } finally {
        await chmod(join(folder, "book.pdf"), 0o644);
      }
    },
  );

  it("reads nothing for an aborted read", async () => {
    const { app, file } = vault(await vaultFile(), desktop([]));
    const source = vaultSource(app, file);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    const aborted = new AbortController();
    aborted.abort();

    await expect(source.read(0, 1024, aborted.signal)).rejects.toThrow();
  });

  it("reports a modify of its own file, and stops when the reader stops watching", async () => {
    const { app, file, modify, listeners } = vault(
      await vaultFile(),
      desktop([]),
    );
    const source = vaultSource(app, file);
    let changes = 0;
    const stop = source.watch?.(() => changes++);
    modify(file);
    modify({ path: "other.pdf" });
    stop?.();
    modify(file);

    expect(changes).toBe(1);
    expect(listeners.size).toBe(0);
  });
});

describe("vaultSource without Node", () => {
  it("reads the whole file through the vault, and still reports a modify", async () => {
    const { app, file, modify } = vault(await vaultFile(), {
      getName: () => "mobile",
    });
    const source = vaultSource(app, file);
    if (source.kind === "ranged") throw new Error("expected a whole source");
    let changes = 0;
    source.watch?.(() => changes++);
    modify(file);

    expect(await source.read(signal)).toEqual(BYTES);
    expect(changes).toBe(1);
  });
});
