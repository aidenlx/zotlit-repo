import { Schema } from "effect";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PdfLoadError } from "#/core/engine/error.ts";
import {
  RANGE_READ_FROM,
  vaultSource,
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
      getResourcePath: (resource: { path: string }) =>
        `capacitor://localhost/_capacitor_file_/vault/${resource.path}?1`,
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

  it.skipIf(process.getuid?.() === 0)(
    "fails a read with the file system's error, not as changed, when the file can no longer be opened",
    async () => {
      const { app, file } = vault(await vaultFile(), desktop([]));
      const source = vaultSource(app, file, noRanges);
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
    const source = vaultSource(app, file, noRanges);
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
    const source = vaultSource(app, file, noRanges);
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
  const picked = await source.pick?.(signal, { large: false });
  if (picked?.kind !== "ranged") throw new Error("expected a ranged source");
  return picked;
}

describe("vaultSource on Obsidian Mobile", () => {
  it("reads a PDF below the limit whole through the vault, with no check of ranges, and still reports a modify", async () => {
    const { app, file, modify } = vault(await vaultFile(), {});
    let checks = 0;
    const source = vaultSource(app, file, async () => {
      checks++;
      return true;
    });
    let changes = 0;
    source.watch?.(() => changes++);
    modify(file);

    const picked = await source.pick?.(signal, { large: false });
    if (!picked || picked.kind === "ranged")
      throw new Error("expected a whole source");
    expect(await picked.read(signal)).toEqual(BYTES);
    expect(checks).toBe(0);
    expect(changes).toBe(1);
  });

  it("reads a large PDF by range from its resource URL when Obsidian serves ranges", async () => {
    const server = localServer(RANGE_READ_FROM);
    const { app, file } = await mobileVault(RANGE_READ_FROM);
    const picked = await rangedOf(vaultSource(app, file, async () => true));
    expect(picked.size).toBe(RANGE_READ_FROM);
    const bytes = await picked.read(1_000_000, 4096, signal);
    expect(bytes).toEqual(
      Uint8Array.from(
        { length: 4096 },
        (_, index) => (1_000_000 + index) % 251,
      ),
    );
    expect(server.asked).toEqual(["bytes=1000000-1004095"]);
  });

  it("reads a large PDF below the limit whole when Obsidian serves only whole files, as Obsidian's own PDF view does", async () => {
    const { app, file } = await mobileVault(WHOLE_READ_LIMIT - 1);
    const picked = await vaultSource(app, file, noRanges).pick?.(signal, {
      large: false,
    });
    if (!picked || picked.kind === "ranged")
      throw new Error("expected a whole source");
    expect(await picked.read(signal)).toEqual(BYTES);
  });

  it("refuses a PDF at the limit as too-large when Obsidian serves only whole files, and reads it whole once the reader asks", async () => {
    const { app, file } = await mobileVault(WHOLE_READ_LIMIT);
    const source = vaultSource(app, file, noRanges);

    const refused: unknown = await source.pick?.(signal, { large: false }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(isPdfLoadError(refused) && refused.reason).toBe("too-large");

    const picked = await source.pick?.(signal, { large: true });
    if (!picked || picked.kind === "ranged")
      throw new Error("expected a whole source");
    expect(await picked.read(signal)).toEqual(BYTES);
  });

  it("reads only the bytes it asks for when the server sends the rest of the file after the range, as on Android, and cancels the rest", async () => {
    const server = localServer(WHOLE_READ_LIMIT, "rest");
    const { app, file } = await mobileVault(WHOLE_READ_LIMIT);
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

  it("reads at most four ranges at once, and starts a waiting read when one ends", async () => {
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
          "Content-Range": `bytes ${start}-${last}/${WHOLE_READ_LIMIT}`,
        },
      });
    });
    const { app, file } = await mobileVault(WHOLE_READ_LIMIT);
    const picked = await rangedOf(vaultSource(app, file, async () => true));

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
    localServer(WHOLE_READ_LIMIT + 10);
    const { app, file, disk } = await mobileVault(WHOLE_READ_LIMIT);
    disk.size = WHOLE_READ_LIMIT + 10;

    const picked = await rangedOf(vaultSource(app, file, async () => true));
    expect(picked.size).toBe(WHOLE_READ_LIMIT + 10);
    expect((await picked.read(WHOLE_READ_LIMIT, 10, signal)).length).toBe(10);
  });

  it("refuses a range read as changed, and loads the file again, when the file on disk changed", async () => {
    const server = localServer(WHOLE_READ_LIMIT);
    const { app, file, disk } = await mobileVault(WHOLE_READ_LIMIT);
    const source = vaultSource(app, file, async () => true);
    let changes = 0;
    source.watch?.(() => changes++);
    const picked = await rangedOf(source);
    server.total = WHOLE_READ_LIMIT + 1;
    disk.size = WHOLE_READ_LIMIT + 1;

    await expect(picked.read(0, 1024, signal)).rejects.toMatchObject({
      reason: "changed",
    });
    expect(changes).toBe(1);
  });

  it.each([
    ["the server reports another size", "range", true],
    ["the server answers with the whole file", "whole", false],
    ["the body ends before the range", "short", false],
  ] as const)(
    "fails a range read with an error, not as changed, when %s and the file on disk did not change",
    async (_case, answer, otherSize) => {
      const server = localServer(WHOLE_READ_LIMIT, answer);
      const { app, file } = await mobileVault(WHOLE_READ_LIMIT);
      const source = vaultSource(app, file, async () => true);
      let changes = 0;
      source.watch?.(() => changes++);
      const picked = await rangedOf(source);
      if (otherSize) server.total = WHOLE_READ_LIMIT + 1;

      const failed: unknown = await picked.read(0, 1024, signal).then(
        () => null,
        (error: unknown) => error,
      );
      expect(failed).toMatchObject({ reason: "failed" });
      expect(changes).toBe(0);
    },
  );
});
