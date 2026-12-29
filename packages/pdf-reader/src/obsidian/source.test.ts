import type { WholeDocumentSource } from "#/core/index.ts";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  open,
  rm,
  stat,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fetchRange } from "@zotlit/resource-pack/fetch-range.ts";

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

const noRanges = async () => false;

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
  const kept = new Map<string, unknown>();
  const app = {
    loadLocalStorage: (key: string) => kept.get(key) ?? null,
    saveLocalStorage: (key: string, value: unknown) => kept.set(key, value),
    vault: {
      adapter,
      readBinary: vi.fn(async () => BYTES.slice().buffer),
      getResourcePath: (resource: { path: string }) =>
        `http://localhost/_capacitor_file_/vault/${resource.path}?1`,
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
const noBytes = () => Promise.reject(new Error("PDF.js has no whole file"));

const LONG = Uint8Array.from({ length: 2.5 * MiB }, (_, at) => (at >> 9) % 251);
const md5 = (bytes: Uint8Array) =>
  createHash("md5").update(bytes).digest("hex");

describe("vaultSource on desktop", () => {
  it("hashes each version of a file once, and knows its MD5 at the next open", async () => {
    const path = join(folder, "book.pdf");
    await writeFile(path, LONG);
    const { app, file } = vault(await vaultFile(), {
      ...desktop([]),
      stat: async () => ({ ...(await vaultFile()).stat, type: "file" }),
    });
    const open = () => rangedOf(vaultSource(app, file, noRanges));
    const first = await open();
    expect(first.md5).toBeUndefined();
    expect(await first.readMd5(signal, noBytes)).toBe(md5(LONG));
    expect((await open()).md5).toBe(md5(LONG));

    const edited = LONG.toReversed();
    await writeFile(path, edited);
    await utimes(path, 1, 1);
    const second = await open();
    expect(second.md5).toBeUndefined();
    expect(await second.readMd5(signal, noBytes)).toBe(md5(edited));
  });

  it("gives the MD5 of a file above the limit of a whole read", async () => {
    await truncate(join(folder, "book.pdf"), WHOLE_READ_LIMIT + 1);
    const known = await vaultFile();
    const { app, file } = vault(known, {
      ...desktop([]),
      stat: async () => ({ ...known.stat, type: "file" }),
    });
    const picked = await rangedOf(vaultSource(app, file, noRanges));
    expect(await picked.readMd5(signal, noBytes)).toMatch(/^[0-9a-f]{32}$/);
  });

  it("pins desktop ranges and PDF.js copies to the file that opened", async () => {
    const known = await vaultFile();
    const { app, file } = vault(known, {
      ...desktop([]),
      stat: async () => ({ ...known.stat, type: "file" }),
    });
    const source = vaultSource(app, file, noRanges);
    const picked = await rangedOf(source);
    const copy = vi.fn(async () => BYTES);
    expect(await source.copyWhole(signal, copy)).toBeNull();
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
    const source = vaultSource(app, file, noRanges);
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
    const source = vaultSource(app, file, noRanges);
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
    const source = vaultSource(app, file, noRanges);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    known.stat.size = BYTES.length + 100;

    await expect(
      source.read(BYTES.length - 50, 150, signal),
    ).rejects.toMatchObject({ reason: "changed" });
  });

  it("fails a read with the file system's error, not as changed, when the file can no longer be opened", async () => {
    const { app, file } = vault(await vaultFile(), desktop([]));
    const source = vaultSource(app, file, noRanges);
    if (source.kind !== "ranged") throw new Error("expected a ranged source");
    await rm(join(folder, "book.pdf"));

    const failure: unknown = await source.read(0, 1024, signal).then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ code: "ENOENT" });
    expect(failure).not.toHaveProperty("reason");
  });

  it("reports a modify of its own file, and stops when the reader stops watching", async () => {
    const { app, file, modify, listeners } = vault(
      await vaultFile(),
      desktop([]),
    );
    const source = vaultSource(app, file, noRanges);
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
    expect(url).toBe("http://localhost/_capacitor_file_/vault/book.pdf?1");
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

async function wholeOf(source: ReturnType<typeof vaultSource>) {
  const picked = await source.pick(signal, { large: false });
  if (picked.kind === "ranged") throw new Error("expected a whole source");
  return picked;
}

const boundaries = [RANGE_READ_FROM - 1, WHOLE_READ_LIMIT];

describe("whole reads on Obsidian Mobile", () => {
  it.each([
    {
      name: "below the range limit",
      size: RANGE_READ_FROM - 1,
      cached: RANGE_READ_FROM,
      rangeSize: false,
      tooLarge: false,
    },
    {
      name: "at the range limit",
      size: RANGE_READ_FROM,
      cached: RANGE_READ_FROM - 1,
      rangeSize: true,
      tooLarge: false,
    },
    {
      name: "below the whole-read limit",
      size: WHOLE_READ_LIMIT - 1,
      cached: WHOLE_READ_LIMIT,
      rangeSize: true,
      tooLarge: false,
    },
    {
      name: "at the whole-read limit",
      size: WHOLE_READ_LIMIT,
      cached: WHOLE_READ_LIMIT - 1,
      rangeSize: true,
      tooLarge: true,
    },
  ])(
    "selects by the size on disk, not in the vault, $name",
    async ({ size, cached, rangeSize, tooLarge }) => {
      const { app, file, disk, readBinary } = await mobileVault(cached);
      disk.size = size;
      for (const ranges of [false, true]) {
        const source = vaultSource(app, file, async () => ranges);
        for (const large of [false, true]) {
          const selection = await source
            .pick(signal, { large })
            .catch((error: unknown) => error);
          const expected =
            ranges && rangeSize
              ? { kind: "ranged", size }
              : tooLarge && !large
                ? { reason: "too-large" }
                : { releaseWorkerOnClose: rangeSize };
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

  it("starts the whole read of a reload only after the read before it ends", async () => {
    const { app, file, readBinary } = await mobileVault(BYTES.length);
    const source = vaultSource(app, file, noRanges);
    const other = await mobileVault(BYTES.length);
    const otherPdf = await wholeOf(
      vaultSource(other.app, other.file, noRanges),
    );
    const started = Promise.withResolvers<void>();
    const bytes = Promise.withResolvers<ArrayBuffer>();
    readBinary.mockImplementationOnce(() => {
      started.resolve();
      return bytes.promise;
    });
    const closed = new AbortController();
    const opened = await wholeOf(source);
    const first = opened.read(closed.signal);
    await started.promise;

    closed.abort();
    const reloaded = await wholeOf(source);
    const second = reloaded.read(signal);
    await otherPdf.read(signal);
    expect(readBinary).toHaveBeenCalledTimes(1);

    bytes.resolve(BYTES.slice().buffer);
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(await second).toEqual(BYTES);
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
    "does not transfer the consent for a file that grew to a different %s",
    async (field) => {
      const { app, file, disk, readBinary } = await mobileVault(4);
      const source = vaultSource(app, file, noRanges);
      const picked = await source.pick(signal, { large: false });
      if (picked.kind === "ranged") throw new Error("expected a whole source");
      disk.size = WHOLE_READ_LIMIT;
      await expect(picked.read(signal)).rejects.toMatchObject({
        reason: "too-large",
      });
      if (field === "path") Object.assign(file, { path: "another.pdf" });
      else if (field === "size") disk.size++;
      else disk.mtime++;
      await expect(source.pick(signal, { large: true })).rejects.toMatchObject({
        reason: "too-large",
      });
      await expect(source.pick(signal, { large: true })).resolves.toMatchObject(
        { releaseWorkerOnClose: true },
      );
      expect(readBinary).not.toHaveBeenCalled();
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
});

describe("vaultSource on Obsidian Mobile", () => {
  it("takes the MD5 of a file that it reads whole from PDF.js, and does not read the file again", async () => {
    const { app, file, readBinary } = await mobileVault(LONG.length);
    const picked = await wholeOf(vaultSource(app, file, noRanges));
    const held = async (offset: number, length: number) =>
      LONG.slice(offset, offset + length);
    expect(await picked.readMd5(signal, held)).toBe(md5(LONG));
    expect(readBinary).not.toHaveBeenCalled();
  });

  it("reads a PDF below 200 MiB whole through the vault, with no check of ranges, and still reports a modify", async () => {
    const { app, file, modify } = await mobileVault(BYTES.length);
    let checks = 0;
    const source = vaultSource(app, file, async () => {
      checks++;
      return true;
    });
    let changes = 0;
    source.watch(() => changes++);
    modify(file);

    const picked = await source.pick(signal, { large: false });
    if (picked.kind === "ranged") throw new Error("expected a whole source");
    expect(await picked.read(signal)).toEqual(BYTES);
    expect(picked).toHaveProperty("releaseWorkerOnClose", false);
    expect(checks).toBe(0);
    expect(changes).toBe(1);
  });

  it("reads a PDF of 200 MiB by range from its resource URL when Obsidian serves ranges", async () => {
    const server = localServer(200 * MiB);
    const { app, file } = await mobileVault(200 * MiB);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
    expect(picked.size).toBe(200 * MiB);
    const bytes = await picked.read(1_000_000, 4096, signal);
    expect(bytes).toEqual(
      Uint8Array.from(
        { length: 4096 },
        (_, index) => (1_000_000 + index) % 251,
      ),
    );
    expect(server.asked).toEqual(["bytes=1000000-1004095"]);
  });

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

  it("reads only the bytes it asks for when the server sends the rest of the file after the range, as on Android, and cancels the rest", async () => {
    const server = localServer(400 * MiB, "rest");
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file, async () => true));

    const bytes = await picked.read(1_000_000, 4096, signal);
    expect(bytes).toEqual(
      Uint8Array.from(
        { length: 4096 },
        (_, index) => (1_000_000 + index) % 251,
      ),
    );
    expect(server.given).toBe(65_536);
    expect(server.cancelled).toBe(1);
  });

  /** A server that answers with the headers of the last request, as on Android when two requests run at once. */
  const mixingServer = () => {
    const asked = Promise.withResolvers<void>();
    let lastRange = "";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const range = (new Headers(init.headers).get("Range") ?? "").slice(
        "bytes=".length,
      );
      const size = url.endsWith("main.js") ? 2 * MiB : 400 * MiB;
      lastRange = `${range}/${size}`;
      asked.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const [start = 0, last = 0] = range.split("-").map(Number);
      return new Response(new Uint8Array(last + 1 - start).fill(start / 1024), {
        status: 206,
        headers: { "Content-Range": `bytes ${lastRange}` },
      });
    });
    return { asked: asked.promise };
  };
  const openedAt = async (path: string) => {
    const { app, file } = await mobileVault(400 * MiB);
    Object.assign(file, { path });
    return rangedOf(vaultSource(app, file, async () => true));
  };

  it("gives each range that two open PDFs ask for at once from a server that mixes the answers of parallel reads, as on Android", async () => {
    mixingServer();
    const documents = [
      await openedAt("a.pdf"),
      await openedAt("b.pdf"),
    ] as const;

    const reads = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        documents[index % 2 === 0 ? 0 : 1].read(index * 1024, 1024, signal),
      ),
    );
    expect(reads.map((bytes) => [bytes.length, bytes[0]])).toEqual(
      Array.from({ length: 10 }, (_, index) => [1024, index]),
    );
  });

  it("gives a PDF its range when a pack is read during the PDF read from that server", async () => {
    const server = mixingServer();
    const pdf = await openedAt("a.pdf");

    const page = pdf.read(7 * 1024, 1024, signal);
    await server.asked;
    const entry = fetchRange(
      "http://localhost/_capacitor_file_/vault/.obsidian/plugins/zotlit-reader-pack/main.js",
    )(5 * 1024, 2048);

    expect(await page).toEqual(new Uint8Array(1024).fill(7));
    expect(await entry).toEqual(new Uint8Array(2048).fill(5));
  });

  it("loads the file again once for a change that several reads find, and once more for a change after the reload", async () => {
    const server = localServer(400 * MiB);
    const { app, file, disk } = await mobileVault(400 * MiB);
    const source = vaultSource(app, file, async () => true);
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
      const server = localServer(400 * MiB, answer);
      const { app, file } = await mobileVault(400 * MiB);
      const source = vaultSource(app, file, async () => true);
      let changes = 0;
      source.watch(() => changes++);
      const picked = await rangedOf(source);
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
    "fails a range read after 30 s with no byte of its %s, as other failed reads fail, and then starts a waiting read",
    async (stops) => {
      const server = pacedServer((call) =>
        call > 1
          ? { headers: 0, body: 0 }
          : stops === "headers"
            ? { headers: "never", body: 0 }
            : { headers: 0, body: "never" },
      );
      const { app, file } = await mobileVault(400 * MiB);
      const source = vaultSource(app, file, async () => true);
      let changes = 0;
      source.watch(() => changes++);
      const picked = await rangedOf(source);

      const outcomes = outcomesOf(
        Array.from({ length: 2 }, (_, index) =>
          picked.read(index * 1024, 1024, signal),
        ),
      );
      await vi.advanceTimersByTimeAsync(30_000 - 1);
      expect(server.calls).toBe(1);
      expect(outcomes).toEqual(["pending", "pending"]);

      await vi.advanceTimersByTimeAsync(1);
      expect(outcomes[0]).toMatchObject({ reason: "failed" });
      await vi.runAllTimersAsync();
      expect(outcomes[1]).toEqual(bytesOf(1024, 1024));
      expect(server.ended).toBe(2);
      expect(changes).toBe(0);
    },
  );

  it("ends a waiting range read as soon as the caller aborts it, and then starts the read after it", async () => {
    const server = pacedServer((call) => ({
      headers: call > 1 ? 0 : "never",
      body: 0,
    }));
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
    const caller = new AbortController();

    const outcomes = outcomesOf([
      picked.read(0, 1024, signal),
      picked.read(1024, 1024, caller.signal),
      picked.read(2048, 1024, signal),
    ]);
    await server.reached(1);
    await vi.advanceTimersByTimeAsync(1000);
    caller.abort();
    await vi.advanceTimersByTimeAsync(1);
    const afterAbort = [...outcomes];
    await vi.runAllTimersAsync();
    expect(afterAbort).toMatchObject([
      "pending",
      { name: "AbortError" },
      "pending",
    ]);
    expect(outcomes[2]).toEqual(bytesOf(2048, 1024));
    expect(server.calls).toBe(2);
  });

  it("goes on with a slow range read while each part comes within 30 s", async () => {
    pacedServer(() => ({ headers: 20_000, body: 20_000 }));
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file, async () => true));

    const outcomes = outcomesOf([picked.read(1_000_000, 4096, signal)]);
    await vi.advanceTimersByTimeAsync(5 * 20_000);
    expect(outcomes).toEqual([bytesOf(1_000_000, 4096)]);
  });

  it("ends a range read that gets no bytes when the caller aborts it, as an abort and not as a failure", async () => {
    const server = pacedServer(() => ({ headers: 0, body: "never" }));
    const { app, file } = await mobileVault(400 * MiB);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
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
