import type { WholeDocumentSource } from "#/core/index.ts";
import { Schema } from "effect";
import { mkdtemp, open, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  bodyCases,
  bodyAnswer,
  rangeAnswers,
} from "@zotlit/plugin-kernel/__fixtures__/range-answers.ts";

import { PdfLoadError } from "#/core/engine/error.ts";
import {
  vaultSource,
  RANGE_READ_FROM,
  WHOLE_READ_LIMIT,
} from "#/obsidian/source.ts";

const BYTES = Uint8Array.from({ length: 300_000 }, (_, index) => index % 251);

let folder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "vault-source-"));
  await writeFile(join(folder, "book.pdf"), BYTES);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(folder, { recursive: true, force: true });
});

const MiB = 1024 * 1024;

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
      readBinary: vi.fn(async () => BYTES.slice().buffer),
      getResourcePath: (resource: { path: string }) =>
        `capacitor://localhost/_capacitor_file_/vault/${resource.path}?1`,
      on: (
        event: "modify" | "rename",
        listener: (changed: unknown) => void,
      ) => {
        if (event === "modify") listeners.add(listener);
        return listener;
      },
      offref: (listener: (changed: unknown) => void) => {
        listeners.delete(listener);
      },
    },
  };
  return {
    readBinary: app.vault.readBinary,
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
const noRanges = async () => false;

describe("vaultSource on desktop", () => {
  it.each(["cancel", "rename"])(
    "stops before desktop I/O on %s after the descriptor check",
    async (event) => {
      const known = await vaultFile();
      const caller = new AbortController();
      const read = vi.fn(async () => ({ bytesRead: BYTES.length }));
      const { app, file } = vault(known, {
        ...desktop([]),
        stat: async () => ({ ...known.stat, type: "file" }),
        fsPromises: {
          open: async () => ({
            stat: () =>
              new Promise((resolve) => {
                queueMicrotask(() => {
                  resolve({ size: BYTES.length, mtimeMs: known.stat.mtime });
                  queueMicrotask(() => {
                    if (event === "cancel") caller.abort();
                    else known.path = "other.pdf";
                  });
                });
              }),
            read,
            close: async () => {},
          }),
        },
      });
      const source = vaultSource(app, file, noRanges);
      const changed = vi.fn();
      source.watch(changed);
      const picked = await rangedOf(source);
      await expect(
        picked.read(0, BYTES.length, caller.signal),
      ).rejects.toMatchObject(
        event === "cancel" ? { name: "AbortError" } : { reason: "changed" },
      );
      expect(read).not.toHaveBeenCalled();
      expect(changed).toHaveBeenCalledTimes(event === "rename" ? 1 : 0);
    },
  );

  it("pins desktop ranges and PDF.js copies to the file that opened", async () => {
    const known = await vaultFile();
    const { app, file } = vault(known, {
      ...desktop([]),
      stat: async () => ({ ...known.stat, type: "file" }),
    });
    const source = vaultSource(app, file, noRanges);
    const picked = await rangedOf(source);
    const copy = vi.fn(async () => BYTES);
    expect(await picked.copyWhole(signal, copy)).toBe(BYTES);
    known.path = "different.pdf";
    await expect(picked.copyWhole(signal, copy)).rejects.toMatchObject({
      reason: "changed",
    });
    await expect(picked.read(0, 4, signal)).rejects.toMatchObject({
      reason: "changed",
    });
    expect(copy).toHaveBeenCalledTimes(1);
  });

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

  it.each(bodyCases)(
    "reads only the opened desktop file for %s bytes",
    async (mode) => {
      const known = await vaultFile();
      const { app, file } = vault(known, desktop([]));
      const source = vaultSource(app, file);
      if (source.kind !== "ranged") throw new Error("expected a ranged source");
      const start = 2048;
      const end = 4096;
      const { body } = bodyAnswer(mode, BYTES, { start, end });
      const unchanged = mode === "correct" || mode === "untagged";
      if (!unchanged) {
        const path = join(folder, known.path);
        await writeFile(
          path,
          Buffer.concat([BYTES.slice(0, start), body, BYTES.slice(end)]),
        );
        const later = (known.stat.mtime + 60_000) / 1000;
        await utimes(path, later, later);
      }
      const answer = await source
        .read(start, end - start, signal)
        .catch((error: unknown) => error);
      expect(answer).toMatchObject(
        unchanged ? BYTES.slice(start, end) : { reason: "changed" },
      );
    },
  );

  it("refuses bytes if the file changes during a desktop read", async () => {
    const known = await vaultFile();
    const adapter = desktop([]);
    const { app, file } = vault(known, {
      ...adapter,
      fsPromises: {
        open: async (path: string) => {
          const handle = await open(path, "r");
          return {
            stat: () => handle.stat(),
            close: () => handle.close(),
            read: async (buffer: Uint8Array) => {
              const read = await handle.read(buffer);
              const later = (known.stat.mtime + 60_000) / 1000;
              await utimes(path, later, later);
              return read;
            },
          };
        },
      },
    });
    const source = vaultSource(app, file);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    await expect(source.read(0, 4, signal)).rejects.toMatchObject({
      reason: "changed",
    });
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

  it("fails a read with the file system's error, not as changed, when the file can no longer be opened", async () => {
    const { app, file } = vault(await vaultFile(), desktop([]));
    const source = vaultSource(app, file);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    await rm(join(folder, "book.pdf"));

    const failure: unknown = await source.read(0, 1024, signal).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "ENOENT" });
    expect(failure).not.toHaveProperty("reason");
  });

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
    const stop = source.watch(() => changes++);
    modify(file);
    modify({ path: "other.pdf" });
    stop?.();
    modify(file);

    expect(changes).toBe(1);
    expect(listeners.size).toBe(0);
  });
});

const isPdfLoadError = Schema.is(PdfLoadError);

/** A file of `size` bytes on the app's local server, where byte `i` is `i % 251`. */
function localServer(
  size: number,
  answer: "range" | "whole" | "rest" | "short" = "range",
): {
  readonly asked: string[];
  total: number;
  given: number;
  cancelled: number;
} {
  const server = { asked: [] as string[], total: size, given: 0, cancelled: 0 };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    expect(url).toBe("capacitor://localhost/_capacitor_file_/vault/book.pdf?1");
    const header = new Headers(init.headers).get("Range") ?? "";
    server.asked.push(header);
    if (answer === "whole") return new Response("%PDF-", { status: 200 });
    const [start = 0, last = 0] = header
      .slice("bytes=".length)
      .split("-")
      .map(Number);
    const headers = {
      "Content-Range": `bytes ${start}-${last}/${server.total}`,
    };
    if (answer === "rest") {
      let at = start;
      const rest = new ReadableStream<Uint8Array>(
        {
          pull: (controller) => {
            const length = Math.min(65_536, server.total - at);
            if (length <= 0) {
              controller.close();
              return;
            }
            controller.enqueue(
              Uint8Array.from({ length }, (_, index) => (at + index) % 251),
            );
            at += length;
            server.given += length;
          },
          cancel: () => {
            server.cancelled++;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(rest, { status: 206, headers });
    }
    const bytes = Uint8Array.from(
      { length: last + 1 - start - (answer === "short" ? 1 : 0) },
      (_, index) => (start + index) % 251,
    );
    return new Response(bytes, {
      status: 206,
      headers: {
        "Content-Range": `bytes ${start}-${last}/${server.total}`,
      },
    });
  });
  return server;
}

async function mobileFile(size: number) {
  const known = await vaultFile();
  known.stat.size = size;
  return known;
}

/** A vault on Obsidian Mobile whose file has `size` bytes. A test changes the file on disk through `disk`, which Obsidian has not seen. */
async function mobileVault(size: number) {
  const known = await mobileFile(size);
  const disk = { size, mtime: known.stat.mtime };
  const adapter = { stat: async () => ({ type: "file", ctime: 0, ...disk }) };
  return { ...vault(known, adapter), disk };
}

async function rangedOf(source: ReturnType<typeof vaultSource>) {
  const picked = await source.pick(signal, { large: false });
  if (picked.kind !== "ranged") throw new Error("expected a ranged source");
  return picked;
}

const boundaries = [RANGE_READ_FROM, WHOLE_READ_LIMIT].flatMap((size) => [
  size - 1,
  size,
  size + 1,
]);

describe("whole reads on Obsidian Mobile", () => {
  it.each(
    boundaries.flatMap((size) =>
      boundaries.map((cached) => ({ size, cached })),
    ),
  )(
    "selects for $size bytes on disk when the vault reports $cached",
    async ({ size, cached }) => {
      const { app, file, disk, readBinary } = await mobileVault(cached);
      disk.size = size;
      for (const ranges of [false, true]) {
        const source = vaultSource(app, file, async () => ranges);
        for (const large of [false, true]) {
          const selection = await source
            .pick(signal, { large })
            .catch((error: unknown) => error);
          const expected =
            ranges && size >= RANGE_READ_FROM
              ? { kind: "ranged", size }
              : !large && size >= WHOLE_READ_LIMIT
                ? { reason: "too-large" }
                : { releaseWorkerOnClose: size >= RANGE_READ_FROM };
          expect(selection).toMatchObject(expected);
        }
      }
      expect(readBinary).not.toHaveBeenCalled();
    },
  );

  it.each(boundaries)(
    "checks the current size before each whole read of a file cached at %i bytes",
    async (cached) => {
      const { app, file, disk, readBinary } = await mobileVault(cached);
      const source = vaultSource(app, file, noRanges);
      if (source.kind === "ranged") throw new Error("expected a mobile source");
      const sources: WholeDocumentSource[] = [source];
      if (cached < WHOLE_READ_LIMIT) {
        const picked = await source.pick(signal, { large: false });
        if (picked.kind === "ranged")
          throw new Error("expected a whole source");
        sources.push(picked);
      }
      for (const whole of sources) {
        for (const size of boundaries.filter((n) => n >= WHOLE_READ_LIMIT)) {
          disk.size = size;
          await expect(whole.read(signal)).rejects.toMatchObject({
            reason: "too-large",
          });
          expect(readBinary).not.toHaveBeenCalled();
        }
      }
    },
  );

  it.each(["size", "mtime", "length"] as const)(
    "discards bytes after a change in %s during the read",
    async (field) => {
      const { app, file, disk, readBinary } = await mobileVault(BYTES.length);
      const source = vaultSource(app, file, noRanges);
      const reload = vi.fn();
      source.watch(reload);
      if (source.kind === "ranged") throw new Error("expected a mobile source");
      const picked = await source.pick(signal, { large: false });
      if (picked.kind === "ranged") throw new Error("expected a whole source");
      for (const whole of [source, picked]) {
        const before = { ...disk };
        readBinary.mockImplementationOnce(async () => {
          if (field === "length") return BYTES.slice(1).buffer;
          disk[field]++;
          return BYTES.slice().buffer;
        });
        await expect(whole.read(signal)).rejects.toMatchObject({
          reason: field === "length" ? "unreadable" : "changed",
        });
        expect(reload).toHaveBeenCalledTimes(field === "length" ? 0 : 1);
        reload.mockClear();
        Object.assign(disk, before);
      }
    },
  );

  it.each(
    ["direct", "picked"].flatMap((mode) =>
      ["rename", "cancel"].map((event) => ({ mode, event })),
    ),
  )(
    "does not start a $mode read after $event in the last stat turn",
    async ({ mode, event }) => {
      const known = await vaultFile();
      const caller = new AbortController();
      const stat = vi.fn(async () => ({ type: "file", ...known.stat }));
      const { app, file, readBinary } = vault(known, { stat });
      const source = vaultSource(app, file, noRanges);
      const whole =
        mode === "direct"
          ? source
          : await source.pick(signal, { large: false });
      if (whole.kind === "ranged") throw new Error("expected a whole source");
      stat.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            queueMicrotask(() => {
              resolve({ type: "file", ...known.stat });
              queueMicrotask(() => {
                if (event === "cancel") caller.abort();
                else {
                  known.path = "larger.pdf";
                  known.stat.size = WHOLE_READ_LIMIT + 1;
                }
              });
            });
          }),
      );
      await expect(whole.read(caller.signal)).rejects.toMatchObject(
        event === "cancel" ? { name: "AbortError" } : { reason: "changed" },
      );
      expect(readBinary).not.toHaveBeenCalled();
    },
  );

  it("checks the disk before and after a PDF.js copy and rejects an unpicked copy", async () => {
    const { app, file, disk } = await mobileVault(BYTES.length);
    const source = vaultSource(app, file, noRanges);
    const copy = vi.fn(async () => BYTES);
    expect(await source.copyWhole(signal, copy)).toBeNull();
    const picked = await source.pick(signal, { large: false });
    disk.size = WHOLE_READ_LIMIT;
    await expect(picked.copyWhole(signal, copy)).rejects.toMatchObject({
      reason: "too-large",
    });
    expect(copy).not.toHaveBeenCalled();
    disk.size = BYTES.length;
    await expect(
      picked.copyWhole(signal, async () => {
        disk.mtime++;
        return BYTES;
      }),
    ).rejects.toMatchObject({ reason: "changed" });
  });

  it("reports an inaccessible file as unreadable before picking a source", async () => {
    const { app, file, readBinary } = vault(await vaultFile(), {
      stat: async () => {
        throw new Error("EIO");
      },
    });
    const source = vaultSource(app, file, noRanges);
    await expect(source.pick(signal, { large: false })).rejects.toMatchObject({
      reason: "unreadable",
    });
    expect(readBinary).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { type: "folder" },
    { type: "file", size: Number.NaN, mtime: 0 },
  ])("refuses whole reads without file metadata (%j)", async (stat) => {
    const { app, file, readBinary } = vault(await vaultFile(), {
      stat: async () => stat,
    });
    const source = vaultSource(app, file, noRanges);
    if (source.kind === "ranged") throw new Error("expected a mobile source");
    await expect(source.read(signal)).rejects.toThrow();
    await expect(source.pick(signal, { large: true })).rejects.toThrow();
    expect(readBinary).not.toHaveBeenCalled();
  });

  it("does not probe a replacement URL after a rename during stat", async () => {
    const known = await mobileFile(RANGE_READ_FROM);
    const { app, file } = vault(known, {
      stat: async () => {
        known.path = "renamed.pdf";
        return { type: "file", ...known.stat };
      },
    });
    const probe = vi.fn(async () => true);
    const source = vaultSource(app, file, probe);
    const notify = vi.fn();
    source.watch(notify);
    await expect(source.pick(signal, { large: false })).rejects.toMatchObject({
      reason: "changed",
    });
    expect(notify).toHaveBeenCalledWith("changed");
    expect(probe).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "uses the size after the range probe (ranges %s)",
    async (ranges) => {
      const { app, file, disk, readBinary } =
        await mobileVault(RANGE_READ_FROM);
      const source = vaultSource(app, file, async () => {
        disk.size = WHOLE_READ_LIMIT;
        return ranges;
      });
      const picked = await source
        .pick(signal, { large: false })
        .catch((error: unknown) => error);
      expect(picked).toMatchObject(
        ranges
          ? { kind: "ranged", size: WHOLE_READ_LIMIT }
          : { reason: "too-large" },
      );
      expect(readBinary).not.toHaveBeenCalled();
    },
  );

  it.each(["path", "mtime", "size"])(
    "binds a queued warning to the %s at admission",
    async (field) => {
      const { app, file, disk, readBinary } = await mobileVault(4);
      const source = vaultSource(app, file, noRanges);
      const picked = await source.pick(signal, { large: false });
      if (picked.kind === "ranged") throw new Error("expected a whole source");
      disk.size = WHOLE_READ_LIMIT;
      await expect(picked.read(signal)).rejects.toMatchObject({
        reason: "too-large",
      });
      if (field === "path") Object.assign(file, { path: "other.pdf" });
      else if (field === "size") disk.size++;
      else disk.mtime++;
      await expect(source.pick(signal, { large: true })).rejects.toMatchObject({
        reason: "too-large",
      });
      expect(readBinary).not.toHaveBeenCalled();
    },
  );

  it("skips a selection copy if filling the missing ranges would exhaust the budget", async () => {
    const { app, file } = await mobileVault(RANGE_READ_FROM);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
    localServer(picked.size);
    await picked.read(0, 1024, signal);
    const copy = vi.fn(() => picked.read(1024, picked.size - 1024, signal));
    expect(await picked.copyWhole(signal, copy)).toBeNull();
    expect(copy).not.toHaveBeenCalled();
    expect(await picked.read(1024, 4, signal)).toHaveLength(4);
  });

  it("charges both mobile probes before reserving a recovery range", async () => {
    const size = WHOLE_READ_LIMIT - 1024;
    const { app, file } = await mobileVault(size);
    const server = localServer(size);
    const picked = await rangedOf(vaultSource(app, file));
    expect(server.asked).toEqual(["bytes=0-2047", "bytes=1024-2047"]);
    const stop = vi.fn(async () => {
      throw new Error("unexpected large read");
    });
    vi.stubGlobal("fetch", stop);
    await expect(picked.read(0, size, signal)).rejects.toMatchObject({
      reason: "too-large",
    });
    expect(stop).not.toHaveBeenCalled();
  });

  it.each([0, 201])(
    "counts both edge reads before the recovery range of a PDF %i bytes above the limit",
    async (extra) => {
      const size = WHOLE_READ_LIMIT + extra;
      const { app, file, disk } = await mobileVault(size);
      const source = vaultSource(app, file, async () => true);
      const picked = await rangedOf(source);
      const edge = 128 * 1024;
      const server = localServer(size);
      const edges = [
        picked.read(0, edge, signal),
        picked.read(size - edge, edge, signal),
      ];
      const stop = vi.fn(async () => {
        throw new Error("unexpected large read");
      });
      await Promise.all(edges);
      expect(server.asked).toHaveLength(2);
      vi.stubGlobal("fetch", stop);
      const middle = size - edge * 2;
      await expect(picked.read(edge, middle, signal)).rejects.toMatchObject({
        reason: "too-large",
      });
      expect(stop).not.toHaveBeenCalled();
      disk.mtime++;
      const replacement = await source.pick(signal, { large: true });
      expect(await replacement.copyWhole(signal, stop)).toBeNull();
    },
  );

  it.each(["path", "size", "mtime"])(
    "does not transfer consent to a different %s",
    async (field) => {
      const { app, file, disk } = await mobileVault(WHOLE_READ_LIMIT);
      const source = vaultSource(app, file, noRanges);
      await expect(source.pick(signal, { large: false })).rejects.toMatchObject(
        { reason: "too-large" },
      );
      if (field === "path") Object.assign(file, { path: "another.pdf" });
      else if (field === "size") disk.size++;
      else disk.mtime++;
      await expect(source.pick(signal, { large: true })).rejects.toMatchObject({
        reason: "too-large",
      });
      await expect(source.pick(signal, { large: true })).resolves.toMatchObject(
        { releaseWorkerOnClose: true },
      );
    },
  );

  it("reselects a changed file before reading even with consent", async () => {
    const { app, file, disk, readBinary } = await mobileVault(WHOLE_READ_LIMIT);
    const source = vaultSource(app, file, noRanges);
    const reload = vi.fn();
    source.watch(reload);
    await expect(source.pick(signal, { large: false })).rejects.toMatchObject({
      reason: "too-large",
    });
    const picked = await source.pick(signal, { large: true });
    if (picked.kind === "ranged") throw new Error("expected a whole source");
    disk.mtime++;
    await expect(picked.read(signal)).rejects.toMatchObject({
      reason: "changed",
    });
    expect(readBinary).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("checks a waiting read after the previous read releases its permit", async () => {
    const { app, file, disk, readBinary } = await mobileVault(BYTES.length);
    const source = vaultSource(app, file, noRanges);
    if (source.kind === "ranged") throw new Error("expected a mobile source");
    const started = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<ArrayBuffer>();
    readBinary.mockImplementationOnce(() => {
      started.resolve();
      return gate.promise;
    });
    const first = source.read(signal);
    await started.promise;
    const second = source.read(signal);
    disk.size = WHOLE_READ_LIMIT;
    gate.resolve(BYTES.slice().buffer);
    expect(await Promise.allSettled([first, second])).toMatchObject([
      { status: "rejected", reason: { reason: "changed" } },
      { status: "rejected", reason: { reason: "too-large" } },
    ]);
    expect(readBinary).toHaveBeenCalledTimes(1);
  });
});

describe("vaultSource on Obsidian Mobile", () => {
  it("stops when a PDF disappears, even if Obsidian still knows the file", async () => {
    const known = await mobileFile(400 * MiB);
    localServer(known.stat.size);
    const stat = vi.fn().mockResolvedValue({ type: "file", ...known.stat });
    const { app, file } = vault(known, { stat });
    const source = vaultSource(app, file);
    const reload = vi.fn();
    source.watch(reload);
    const picked = await rangedOf(source);
    stat.mockResolvedValue(null);
    await expect(picked.read(8, 4, signal)).rejects.toMatchObject({
      reason: "gone",
    });
    expect(reload).not.toHaveBeenCalled();
    await expect(source.pick(signal, { large: false })).rejects.toMatchObject({
      reason: "unreadable",
    });
  });

  it.each(bodyCases)(
    "checks the PDF URL at each pick with %s replies",
    async (mode) => {
      const { app, file } = await mobileVault(200 * MiB);
      const source = vaultSource(app, file);
      const url = "capacitor://localhost/_capacitor_file_/vault/book.pdf?1";
      for (const reply of ["correct", mode] as const) {
        const fetch = vi.fn(async (resource: string, init: RequestInit) => {
          expect(resource).toBe(url);
          const start =
            new Headers(init.headers).get("range") === "bytes=0-2047"
              ? 0
              : 1024;
          const { body, headers } = bodyAnswer(reply, BYTES, {
            start,
            end: 2048,
          });
          headers["content-range"] = `bytes ${start}-2047/${200 * MiB}`;
          return new Response(body, { status: 206, headers });
        });
        vi.stubGlobal("fetch", fetch);
        const picked = await source.pick(signal, { large: false });
        expect(picked.kind === "ranged").toBe(
          reply === "correct" || reply === "untagged",
        );
        expect(fetch).toHaveBeenCalledTimes(2);
      }
    },
  );

  it("returns only the requested interval before the file changes", async () => {
    const size = 400 * MiB;
    localServer(size);
    const { app, file, disk } = await mobileVault(size);
    const picked = await rangedOf(vaultSource(app, file));
    for (const start of [0, 8, size - 4]) {
      for (const { header, from, length, valid } of rangeAnswers(
        start,
        start + 4,
        size,
      )) {
        vi.stubGlobal(
          "fetch",
          async () =>
            new Response(bytesOf(from, length).slice(), {
              status: 206,
              headers: header ? { "Content-Range": header } : {},
            }),
        );
        const answer = await picked
          .read(start, 4, signal)
          .catch((error: unknown) => error);
        expect
          .soft(answer, header || "missing")
          .toMatchObject(valid ? bytesOf(start, 4) : { reason: "failed" });
      }
    }
    localServer(size);
    disk.mtime++;
    await expect(picked.read(8, 4, signal)).rejects.toMatchObject({
      reason: "changed",
    });
  });

  it("reads a PDF below 200 MiB whole through the vault, with no check of ranges, and still reports a modify", async () => {
    const { app, file, modify } = await mobileVault(BYTES.length);
    const server = localServer(BYTES.length);
    const source = vaultSource(app, file);
    let changes = 0;
    source.watch(() => changes++);
    modify(file);

    const picked = await source.pick(signal, { large: false });
    if (picked.kind === "ranged") throw new Error("expected a whole source");
    expect(await picked.read(signal)).toEqual(BYTES);
    expect(picked).toHaveProperty("releaseWorkerOnClose", false);
    expect(server.asked).toEqual([]);
    expect(changes).toBe(1);
  });

  it("reads a PDF of 200 MiB by range from its resource URL when Obsidian serves ranges", async () => {
    const server = localServer(200 * MiB);
    const { app, file } = await mobileVault(200 * MiB);
    const picked = await rangedOf(vaultSource(app, file));
    expect(picked.size).toBe(200 * MiB);
    const bytes = await picked.read(1_000_000, 4096, signal);
    expect(bytes).toEqual(
      Uint8Array.from(
        { length: 4096 },
        (_, index) => (1_000_000 + index) % 251,
      ),
    );
    expect(server.asked).toEqual([
      "bytes=0-2047",
      "bytes=1024-2047",
      "bytes=1000000-1004095",
    ]);
  });

  it.each([200 * MiB, 400 * MiB - 2049])(
    "reads %i bytes whole without a warning and releases the idle worker when ranges are unavailable",
    async (size) => {
      const { app, file, readBinary } = await mobileVault(size);
      localServer(size, "whole");
      const picked = await vaultSource(app, file).pick(signal, {
        large: false,
      });
      if (picked.kind === "ranged") throw new Error("expected a whole source");
      expect(picked).toHaveProperty("releaseWorkerOnClose", true);
      const stop = new Error("stop before allocating the large file");
      readBinary.mockRejectedValueOnce(stop);
      await expect(picked.read(signal)).rejects.toBe(stop);
    },
  );

  it.each([false, true])(
    "opens a new handle after a rename (ranges %s)",
    async (ranges) => {
      const { app, file, readBinary } = await mobileVault(200 * MiB);
      const source = vaultSource(app, file, async () => ranges);
      const picked = await source.pick(signal, { large: false });
      Object.assign(file, { path: "renamed.pdf" });
      expect(picked.key).toBe("book.pdf");
      const read =
        picked.kind === "ranged"
          ? picked.read(0, 1024, signal)
          : picked.read(signal);
      await expect(read).rejects.toMatchObject({ reason: "changed" });
      expect(readBinary).not.toHaveBeenCalled();
      expect((await source.pick(signal, { large: false })).key).toBe(
        "renamed.pdf",
      );
    },
  );

  it("refuses a whole file requested as a range without consent", async () => {
    const { app, file } = await mobileVault(WHOLE_READ_LIMIT);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
    const fetch = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetch);
    await expect(picked.read(0, picked.size, signal)).rejects.toMatchObject({
      reason: "too-large",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("discards a successful range when the file changed during the read", async () => {
    const { app, file, disk } = await mobileVault(WHOLE_READ_LIMIT);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
    vi.stubGlobal("fetch", async () => {
      disk.mtime++;
      return new Response(new Uint8Array(4), {
        status: 206,
        headers: { "Content-Range": `bytes 0-3/${disk.size}` },
      });
    });
    await expect(picked.read(0, 4, signal)).rejects.toMatchObject({
      reason: "changed",
    });
  });

  it("finishes an interrupted whole read before reading the file again", async () => {
    const { app, file, readBinary } = await mobileVault(BYTES.length);
    const source = vaultSource(app, file, noRanges);
    const picked = await source.pick(signal, { large: true });
    if (picked.kind === "ranged") throw new Error("expected a whole source");
    const gate = Promise.withResolvers<ArrayBuffer>();
    const readingStarted = Promise.withResolvers<void>();
    readBinary.mockImplementationOnce(() => {
      readingStarted.resolve();
      return gate.promise;
    });
    const first = new AbortController();
    const reading = picked.read(first.signal);
    await readingStarted.promise;
    first.abort();
    const next = await source.pick(signal, { large: true });
    if (next.kind === "ranged") throw new Error("expected a whole source");
    const reload = next.read(signal);
    const started = readBinary.mock.calls.length;
    gate.resolve(BYTES.slice().buffer);
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(await reload).toEqual(BYTES);
    expect(started).toBe(1);
    expect(readBinary).toHaveBeenCalledTimes(2);
  });

  it("refuses a PDF of 400 MiB as too-large when Obsidian serves only whole files, and reads it whole once the reader asks", async () => {
    const { app, file, readBinary } = await mobileVault(400 * MiB);
    localServer(400 * MiB, "whole");
    const source = vaultSource(app, file);

    const refused: unknown = await source.pick(signal, { large: false }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(isPdfLoadError(refused) && refused.reason).toBe("too-large");

    const picked = await source.pick(signal, { large: true });
    if (picked.kind === "ranged") throw new Error("expected a whole source");
    expect(picked).toHaveProperty("releaseWorkerOnClose", true);
    const stop = new Error("stop before allocating the large file");
    readBinary.mockRejectedValueOnce(stop);
    await expect(picked.read(signal)).rejects.toBe(stop);
  });

  it("reads only the bytes it asks for when the server sends the rest of the file after the range, as on Android, and cancels the rest", async () => {
    const server = localServer(400 * MiB, "rest");
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file));

    const bytes = await picked.read(1_000_000, 4096, signal);
    expect(bytes).toEqual(
      Uint8Array.from(
        { length: 4096 },
        (_, index) => (1_000_000 + index) % 251,
      ),
    );
    expect(server.given).toBe(3 * 65_536);
    expect(server.cancelled).toBe(3);
  });

  it("reads at most four ranges at once, and starts a waiting read when one ends", async () => {
    localServer(400 * MiB);
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file));

    let running = 0;
    let most = 0;
    const answers: (() => void)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      running++;
      most = Math.max(most, running);
      await new Promise<void>((resolve) => answers.push(resolve));
      running--;
      const [start = 0, last = 0] = (
        new Headers(init.headers).get("Range") ?? ""
      )
        .slice("bytes=".length)
        .split("-")
        .map(Number);
      return new Response(new Uint8Array(last + 1 - start), {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${last}/${400 * MiB}`,
        },
      });
    });
    const reads = Array.from({ length: 10 }, (_, index) =>
      picked.read(index * 1024, 1024, signal),
    );
    await vi.waitFor(() => expect(answers.length).toBe(4));
    answers.shift()?.();
    await vi.waitFor(() => expect(answers.length).toBe(4));
    while (answers.length > 0) {
      answers.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect((await Promise.all(reads)).map((bytes) => bytes.length)).toEqual(
      Array.from({ length: 10 }, () => 1024),
    );
    expect(most).toBe(4);
  });

  it("opens a ranged source at the size of the file on disk, which Obsidian has not seen yet", async () => {
    localServer(400 * MiB + 10);
    const { app, file, disk } = await mobileVault(400 * MiB);
    disk.size = 400 * MiB + 10;

    const picked = await rangedOf(vaultSource(app, file));
    expect(picked.size).toBe(400 * MiB + 10);
    expect((await picked.read(400 * MiB, 10, signal)).length).toBe(10);
  });

  it("refuses a range read as changed, and loads the file again, when the file on disk changed", async () => {
    const server = localServer(400 * MiB);
    const { app, file, disk } = await mobileVault(400 * MiB);
    const source = vaultSource(app, file);
    let changes = 0;
    source.watch(() => changes++);
    const picked = await rangedOf(source);
    server.total = 400 * MiB + 1;
    disk.size = 400 * MiB + 1;

    await expect(picked.read(0, 1024, signal)).rejects.toMatchObject({
      reason: "changed",
    });
    expect(changes).toBe(1);
  });

  it("loads the file again once for a change that several reads find, and once more for a change after the reload", async () => {
    const server = localServer(400 * MiB);
    const { app, file, disk } = await mobileVault(400 * MiB);
    const source = vaultSource(app, file);
    let changes = 0;
    source.watch(() => changes++);
    const failures = async (picked: Awaited<ReturnType<typeof rangedOf>>) =>
      Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          picked.read(index * 1024, 1024, signal).then(
            () => null,
            (error: unknown) => error,
          ),
        ),
      );

    const opened = await rangedOf(source);
    server.total = 400 * MiB + 1;
    disk.size = 400 * MiB + 1;
    expect(await failures(opened)).toMatchObject(
      Array.from({ length: 8 }, () => ({ reason: "changed" })),
    );
    expect(changes).toBe(1);

    const reloaded = await rangedOf(source);
    server.total = 400 * MiB + 2;
    disk.size = 400 * MiB + 2;
    expect(await failures(reloaded)).toMatchObject(
      Array.from({ length: 8 }, () => ({ reason: "changed" })),
    );
    expect(changes).toBe(2);
  });

  it.each([
    ["the server reports another size", "range", true],
    ["the server answers with the whole file", "whole", false],
    ["the body ends before the range", "short", false],
  ] as const)(
    "fails a range read with an error, not as changed, when %s and the file on disk did not change",
    async (_case, answer, otherSize) => {
      localServer(400 * MiB);
      const { app, file } = await mobileVault(400 * MiB);
      const source = vaultSource(app, file);
      let changes = 0;
      source.watch(() => changes++);
      const picked = await rangedOf(source);
      const server = localServer(400 * MiB, answer);
      if (otherSize) server.total = 400 * MiB + 1;

      const failed: unknown = await picked.read(0, 1024, signal).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toMatchObject({ reason: "failed" });
      expect(changes).toBe(0);
    },
  );
});

function bytesOf(start: number, length: number): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (start + index) % 251);
}

type Wait = number | "never";

function pacedServer(
  pace: (call: number) => { readonly headers: Wait; readonly body: Wait },
): {
  calls: number;
  ended: number;
  readonly reached: (calls: number) => Promise<void>;
} {
  const waiting = new Map<number, () => void>();
  const server = {
    calls: 0,
    ended: 0,
    reached: (calls: number) =>
      server.calls >= calls
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiting.set(calls, resolve)),
  };
  const after = (wait: Wait, step: () => void) => {
    if (wait === 0) step();
    else if (wait !== "never") setTimeout(step, wait);
  };
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    const { headers, body } = pace(++server.calls);
    waiting.get(server.calls)?.();
    const signal = init.signal ?? new AbortController().signal;
    const [start = 0, last = 0] = (new Headers(init.headers).get("Range") ?? "")
      .slice("bytes=".length)
      .split("-")
      .map(Number);
    let at = start;
    let answered = false;
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => {
          if (!answered) server.ended++;
          reject(signal.reason as Error);
        },
        { once: true },
      );
      after(headers, () => {
        answered = true;
        const stream = new ReadableStream<Uint8Array>(
          {
            start: (controller) => {
              signal.addEventListener(
                "abort",
                () => {
                  controller.error(signal.reason as Error);
                },
                { once: true },
              );
            },
            pull: (controller) =>
              new Promise<void>((pulled) => {
                after(body, () => {
                  const length = Math.min(1024, last + 1 - at);
                  if (length <= 0) controller.close();
                  else controller.enqueue(bytesOf(at, length));
                  at += length;
                  pulled();
                });
              }),
            cancel: () => {
              server.ended++;
            },
          },
          { highWaterMark: 0 },
        );
        resolve(
          new Response(stream, {
            status: 206,
            headers: { "Content-Range": `bytes ${start}-${last}/${400 * MiB}` },
          }),
        );
      });
    });
  });
  return server;
}

function outcomesOf(reads: readonly Promise<Uint8Array>[]): unknown[] {
  const outcomes: unknown[] = reads.map(() => "pending");
  for (const [index, read] of reads.entries()) {
    read.then(
      (bytes) => {
        outcomes[index] = bytes;
      },
      (error: unknown) => {
        outcomes[index] = error;
      },
    );
  }
  return outcomes;
}

describe("vaultSource on Obsidian Mobile, a range read that gets no bytes", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate"],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(["headers", "body"] as const)(
    "fails a range read after 30 s with no byte of its %s, as other failed reads fail, and frees its permit for a waiting read",
    async (stops) => {
      localServer(400 * MiB);
      const { app, file } = await mobileVault(400 * MiB);
      const source = vaultSource(app, file);
      let changes = 0;
      source.watch(() => changes++);
      const picked = await rangedOf(source);
      const server = pacedServer((call) =>
        call > 4
          ? { headers: 0, body: 0 }
          : stops === "headers"
            ? { headers: "never", body: 0 }
            : { headers: 0, body: "never" },
      );

      const outcomes = outcomesOf(
        Array.from({ length: 5 }, (_, index) =>
          picked.read(index * 1024, 1024, signal),
        ),
      );
      await vi.advanceTimersByTimeAsync(30_000 - 1);
      expect(server.calls).toBe(4);
      expect(outcomes).toEqual(Array.from({ length: 5 }, () => "pending"));

      await vi.advanceTimersByTimeAsync(1);
      expect(outcomes.slice(0, 4)).toMatchObject(
        Array.from({ length: 4 }, () => ({ reason: "failed" })),
      );
      await vi.runAllTimersAsync();
      expect(outcomes[4]).toEqual(bytesOf(4 * 1024, 1024));
      expect(server.ended).toBe(5);
      expect(changes).toBe(0);
    },
  );

  it("goes on with a slow range read while each part comes within 30 s", async () => {
    localServer(400 * MiB);
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file));
    pacedServer(() => ({ headers: 20_000, body: 20_000 }));

    const outcomes = outcomesOf([picked.read(1_000_000, 4096, signal)]);
    await vi.advanceTimersByTimeAsync(5 * 20_000);
    expect(outcomes).toEqual([bytesOf(1_000_000, 4096)]);
  });

  it("ends a range read that gets no bytes when the caller aborts it, as an abort and not as a failure", async () => {
    localServer(400 * MiB);
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file));
    const server = pacedServer(() => ({ headers: 0, body: "never" }));

    const caller = new AbortController();

    const outcomes = outcomesOf([picked.read(0, 1024, caller.signal)]);
    await server.reached(1);
    await vi.advanceTimersByTimeAsync(1000);
    caller.abort();
    await vi.runAllTimersAsync();
    expect(outcomes).toMatchObject([{ name: "AbortError" }]);
    expect(outcomes[0]).not.toHaveProperty("reason");
  });
});
