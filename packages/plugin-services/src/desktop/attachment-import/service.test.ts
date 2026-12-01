import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Logger, References, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect } from "vitest";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";

import type { AttachmentImportFixtureOptions } from "./__fixtures__.ts";
import { attachmentImportFixture } from "./__fixtures__.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";

const TEMP_FOLDS_CASE = (() => {
  const probe = mkdtempSync(join(tmpdir(), "zotlit-case-probe-"));
  try {
    mkdirSync(join(probe, "Probe"));
    return existsSync(join(probe, "probe"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

let dataDir: string;
let storageDir: string;
let cacheDir: string;
let baseDir: string;
let outsideDir: string;
let vaultDir: string;
let attachmentsDir: string;

function makeService(options: Partial<AttachmentImportFixtureOptions> = {}) {
  return attachmentImportFixture({
    defaults: platformDefaults,
    dataDir,
    baseAttachmentPath: null,
    basePath: vaultDir,
    ...options,
  });
}

function makeFile(dir: string, name: string) {
  return Effect.promise(async () => {
    const path = join(dir, name);
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, name);
    return path;
  });
}

const imported = Effect.gen(function* () {
  const names = yield* Effect.promise(() => readdir(attachmentsDir));
  const entries = yield* Effect.forEach(
    names,
    (name) =>
      Effect.promise(
        async () =>
          [name, await readFile(join(attachmentsDir, name), "utf8")] as const,
      ),
    { concurrency: "unbounded" },
  );
  return Object.fromEntries(entries);
});

const NOTHING = {
  copied: 0,
  skipped: 0,
  missing: 0,
  blocked: 0,
  refused: 0,
};

beforeEach(async () => {
  dataDir = await realpath(
    await mkdtemp(join(tmpdir(), "zotlit-attachment-import-")),
  );
  storageDir = join(dataDir, "storage");
  cacheDir = join(dataDir, "cache");
  baseDir = join(dataDir, "base");
  outsideDir = join(dataDir, "outside");
  vaultDir = join(dataDir, "vault");
  attachmentsDir = join(vaultDir, "Attachments");
  await Promise.all(
    [storageDir, cacheDir, baseDir, outsideDir, attachmentsDir].map((dir) =>
      mkdir(dir, { recursive: true }),
    ),
  );
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("AttachmentImport", () => {
  it.effect("returns a file URI link when import is disabled", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService({ importEnabled: false });
      const batch = yield* service.prepare("Notes/A.md");
      const image = yield* makeFile(cacheDir, "library/ANNOT.png");

      expect(
        batch.resolveLink({
          source: batch.decide(image, "annotation-cache"),
          vaultName: "ANNOT.png",
        })(),
      ).toBe(`[ANNOT.png](${pathToFileURL(image).href})`);
      const flushResult = yield* batch.flush;
      expect(flushResult).toEqual(NOTHING);
      const importedResult = yield* imported;
      expect(importedResult).toEqual({});
    }),
  );

  it.effect(
    "blocks an absolute linked file outside every root, links it, and counts it",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");
        const outside = yield* makeFile(outsideDir, "elsewhere.pdf");

        expect(
          batch.resolveLink({
            source: batch.decide(outside, "linked-absolute"),
            vaultName: "elsewhere.pdf",
          })(),
        ).toBe(`[elsewhere.pdf](${pathToFileURL(outside).href})`);
        const flushResult = yield* batch.flush;
        expect(flushResult).toEqual({ ...NOTHING, blocked: 1 });
        const importedResult = yield* imported;
        expect(importedResult).toEqual({});
      }),
  );

  it.effect(
    "logs a rendered blocked source at the flush, with its origin and reason only",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");
        const outside = yield* makeFile(outsideDir, "elsewhere.pdf");
        batch.resolveLink({
          source: batch.decide(outside, "linked-absolute"),
          vaultName: "elsewhere.pdf",
        })();
        const records: {
          message: unknown;
          annotations: Record<string, unknown>;
        }[] = [];
        const capture = Logger.make(({ message, fiber }) => {
          records.push({
            message,
            annotations: fiber.getRef(References.CurrentLogAnnotations),
          });
        });

        yield* batch.flush.pipe(Effect.provide(Logger.layer([capture])));

        const blocked = records.filter((record) =>
          JSON.stringify(record.message).includes("Blocked attachment source"),
        );
        const annotations: unknown = expect.objectContaining({
          origin: "linked-absolute",
          reason: "no-trusted-root",
        });
        expect(blocked).toEqual([expect.objectContaining({ annotations })]);
        expect(JSON.stringify(blocked)).not.toContain(outside);
      }),
  );

  it.effect(
    "imports a storage file, an annotation cache image, and a base-directory linked file",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService({
          baseAttachmentPath: baseDir,
        });
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        const cached = yield* makeFile(cacheDir, "library/ANNOT.png");
        const linked = yield* makeFile(baseDir, "papers/paper.pdf");

        expect(
          batch.resolveLink({
            source: batch.decide(stored, "storage"),
            vaultName: "IMG-image.png",
          })(),
        ).toBe("[[Attachments/IMG-image.png]]");
        batch.resolveLink({
          source: batch.decide(cached, "annotation-cache"),
          vaultName: "ANNOT.png",
        })();
        batch.resolveLink({
          source: batch.decide(linked, "linked-base"),
          vaultName: "paper.pdf",
        })();

        const flushResult = yield* batch.flush;
        expect(flushResult).toEqual({ ...NOTHING, copied: 3 });
        const importedResult = yield* imported;
        expect(importedResult).toEqual({
          "IMG-image.png": "IMG12345/image.png",
          "ANNOT.png": "library/ANNOT.png",
          "paper.pdf": "papers/paper.pdf",
        });
      }),
  );

  it.effect(
    "blocks a base-directory linked file when the base preference is unset",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService({ baseAttachmentPath: null });
        const batch = yield* service.prepare("Notes/A.md");
        const linked = yield* makeFile(baseDir, "paper.pdf");

        expect(batch.decide(linked, "linked-base").approved).toBe(false);
      }),
  );

  it.effect("follows a base directory that moved between operations", () =>
    Effect.gen(function* () {
      const movedBase = join(dataDir, "moved-base");
      yield* Effect.promise(() => mkdir(movedBase));
      const { service, moveZotero } = yield* makeService({
        baseAttachmentPath: baseDir,
      });
      const linked = yield* makeFile(movedBase, "paper.pdf");

      expect(
        (yield* service.prepare("Notes/A.md")).decide(linked, "linked-base")
          .approved,
      ).toBe(false);

      yield* moveZotero(
        { dataDir, baseAttachmentPath: movedBase },
        { announce: false },
      );

      expect(
        (yield* service.prepare("Notes/A.md")).decide(linked, "linked-base")
          .approved,
      ).toBe(true);
    }),
  );

  it.effect(
    "rebuilds the snapshot when the resolved Zotero location changes",
    () =>
      Effect.gen(function* () {
        const movedDataDir = join(dataDir, "moved-data");
        yield* Effect.promise(() =>
          mkdir(join(movedDataDir, "storage"), { recursive: true }),
        );
        const { service, moveZotero } = yield* makeService();
        const stored = yield* makeFile(
          movedDataDir,
          "storage/IMG12345/image.png",
        );
        const batch = yield* service.prepare("Notes/A.md");

        expect(batch.decide(stored, "storage").approved).toBe(false);
        const rebuilt = yield* Stream.runCollect(
          service.rootsChanges.pipe(Stream.drop(1), Stream.take(1)),
        ).pipe(Effect.forkChild({ startImmediately: true }));

        yield* moveZotero({ dataDir: movedDataDir, baseAttachmentPath: null });
        yield* Fiber.join(rebuilt);
        expect(batch.decide(stored, "storage").approved).toBe(true);
      }),
  );

  it.effect(
    "produces one summary for a batch holding both approved and blocked sources",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const skips = yield* Stream.runCollect(
          service.skipped.pipe(Stream.take(1)),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        const outsideA = yield* makeFile(outsideDir, "a.pdf");
        const outsideB = yield* makeFile(outsideDir, "b.pdf");

        batch.resolveLink({
          source: batch.decide(stored, "storage"),
          vaultName: "IMG-image.png",
        })();
        for (const [index, path] of [outsideA, outsideB].entries()) {
          batch.resolveLink({
            source: batch.decide(path, "linked-absolute"),
            vaultName: `outside-${index}.pdf`,
          })();
        }

        const flushResult = yield* batch.flush;
        expect(flushResult).toEqual({
          ...NOTHING,
          copied: 1,
          blocked: 2,
        });
        yield* TestClock.adjust("1500 millis");
        const skipsResult = yield* Fiber.join(skips);
        expect(skipsResult).toEqual([
          { blocked: 2, refused: 0, blockedFolders: [outsideDir] },
        ]);
      }),
  );

  it.effect(
    "pools the skips of operations that settle within the idle window into one summary",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const summaries = yield* Stream.runCollect(
          service.skipped.pipe(Stream.take(1)),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        const blockOne = (name: string) =>
          Effect.gen(function* () {
            const batch = yield* service.prepare("Notes/A.md");
            const outside = yield* makeFile(outsideDir, name);
            batch.resolveLink({
              source: batch.decide(outside, "linked-absolute"),
              vaultName: name,
            })();
            yield* batch.flush;
          });

        yield* blockOne("a.pdf");
        yield* TestClock.adjust("1000 millis");
        yield* blockOne("b.pdf");
        yield* TestClock.adjust("1000 millis");
        expect(summaries.pollUnsafe()).toBeUndefined();

        yield* TestClock.adjust("500 millis");
        const summariesResult = yield* Fiber.join(summaries);
        expect(summariesResult).toEqual([
          { blocked: 2, refused: 0, blockedFolders: [outsideDir] },
        ]);
      }),
  );

  it.effect(
    "counts and copies nothing a second time when the same batch is flushed again",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        const outside = yield* makeFile(outsideDir, "elsewhere.pdf");

        batch.resolveLink({
          source: batch.decide(stored, "storage"),
          vaultName: "IMG-image.png",
        })();
        batch.resolveLink({
          source: batch.decide(outside, "linked-absolute"),
          vaultName: "elsewhere.pdf",
        })();

        yield* batch.flush;
        const flushResult = yield* batch.flush;
        expect(flushResult).toEqual(NOTHING);
        const importedResult = yield* imported;
        expect(importedResult).toEqual({
          "IMG-image.png": "IMG12345/image.png",
        });
      }),
  );

  it.effect(
    "imports through a Zotero data directory that is itself a symbolic link",
    () =>
      Effect.gen(function* () {
        const linkedDataDir = join(dataDir, "link-to-data");
        const realDataDir = join(dataDir, "real-data");
        const stored = join(realDataDir, "storage", "IMG12345", "image.png");
        yield* Effect.promise(async () => {
          await mkdir(join(realDataDir, "storage", "IMG12345"), {
            recursive: true,
          });
          await writeFile(stored, "through the link");
          await symlink(realDataDir, linkedDataDir);
        });

        const { service } = yield* makeService({ dataDir: linkedDataDir });
        const batch = yield* service.prepare("Notes/A.md");
        const declared = join(
          linkedDataDir,
          "storage",
          "IMG12345",
          "image.png",
        );

        batch.resolveLink({
          source: batch.decide(declared, "storage"),
          vaultName: "IMG-image.png",
        })();

        const flushResult = yield* batch.flush;
        expect(flushResult).toMatchObject({ copied: 1 });
        const importedResult = yield* imported;
        expect(importedResult).toEqual({
          "IMG-image.png": "through the link",
        });
      }),
  );

  it.effect("queues nothing until the link is rendered", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const batch = yield* service.prepare("Notes/A.md");
      const stored = yield* makeFile(storageDir, "IMG12345/image.png");

      batch.resolveLink({
        source: batch.decide(stored, "storage"),
        vaultName: "IMG-image.png",
      });
      const flushResult = yield* batch.flush;
      expect(flushResult).toEqual(NOTHING);
      const importedResult = yield* imported;
      expect(importedResult).toEqual({});
    }),
  );

  it.effect(
    "creates the attachment folder lazily, only when a copy is queued",
    () =>
      Effect.gen(function* () {
        const { service, vault } = yield* makeService({
          folderPath: "NewFolder",
        });
        yield* Effect.promise(() => mkdir(join(vaultDir, "NewFolder")));
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");

        const link = batch.resolveLink({
          source: batch.decide(stored, "storage"),
          vaultName: "IMG-image.png",
        });
        yield* batch.flush;
        expect(vault.folders.has("NewFolder")).toBe(false);

        link();
        const flushResult = yield* batch.flush;
        expect(flushResult).toMatchObject({ copied: 1 });
        expect(vault.folders.has("NewFolder")).toBe(true);
      }),
  );

  it.effect(
    "fails the flush when a file holds the attachment folder's path",
    () =>
      Effect.gen(function* () {
        const { service, vault } = yield* makeService({
          folderPath: "Taken",
        });
        vault.add("Taken");
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        batch.resolveLink({
          source: batch.decide(stored, "storage"),
          vaultName: "IMG-image.png",
        })();

        const error = yield* Effect.flip(batch.flush);

        expect(error).toMatchObject({
          _tag: "VaultFolderBlockedError",
          path: "Taken",
        });
        const readdirResult = yield* Effect.promise(() => readdir(vaultDir));
        expect(readdirResult).toEqual(["Attachments"]);
        const importedResult = yield* imported;
        expect(importedResult).toEqual({});
      }),
  );

  it.effect(
    "reduces a hostile attachment filename to a single segment inside the attachment folder",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/evil.png");

        batch.resolveLink({
          source: batch.decide(stored, "storage"),
          vaultName: "../../../../etc/passwd",
        })();
        const flushResult = yield* batch.flush;
        expect(flushResult).toMatchObject({ copied: 1 });

        const importedResult = yield* imported;
        expect(Object.values(importedResult)).toEqual(["IMG12345/evil.png"]);
        const readdirResult = yield* Effect.promise(() => readdir(vaultDir));
        expect(readdirResult).toEqual(["Attachments"]);
      }),
  );

  it.effect("queues a copy once across repeated link renders", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const batch = yield* service.prepare("Notes/A.md");
      const stored = yield* makeFile(storageDir, "IMG12345/image.png");

      const link = batch.resolveLink({
        source: batch.decide(stored, "storage"),
        vaultName: "IMG-image.png",
      });
      link();
      link();
      const flushResult = yield* batch.flush;
      expect(flushResult).toEqual({ ...NOTHING, copied: 1 });
      const importedResult = yield* imported;
      expect(importedResult).toEqual({
        "IMG-image.png": "IMG12345/image.png",
      });
    }),
  );

  it.effect("drops what was queued when the batch is discarded", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const batch = yield* service.prepare("Notes/A.md");
      const stored = yield* makeFile(storageDir, "IMG12345/image.png");
      batch.resolveLink({
        source: batch.decide(stored, "storage"),
        vaultName: "IMG-image.png",
      })();

      yield* batch.discard;

      const flushResult = yield* batch.flush;
      expect(flushResult).toEqual(NOTHING);
      const importedResult = yield* imported;
      expect(importedResult).toEqual({});
    }),
  );
});

describe("AttachmentImport approved folders", () => {
  it.effect("imports an absolute linked file once its folder is approved", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const linked = yield* makeFile(outsideDir, "scan.pdf");
      expect(
        (yield* service.prepare("Notes/A.md")).decide(linked, "linked-absolute")
          .approved,
      ).toBe(false);

      yield* service.approveFolder(outsideDir);

      const batch = yield* service.prepare("Notes/A.md");
      batch.resolveLink({
        source: batch.decide(linked, "linked-absolute"),
        vaultName: "scan.pdf",
      })();
      const flushResult = yield* batch.flush;
      expect(flushResult).toMatchObject({
        copied: 1,
        blocked: 0,
        refused: 0,
      });
    }),
  );

  it.effect("stops importing from a folder whose approval is taken back", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const linked = yield* makeFile(outsideDir, "scan.pdf");
      yield* service.approveFolder(outsideDir);

      yield* service.revokeFolder((yield* service.approvedFolders)[0]!);

      const approvedFolders = yield* service.approvedFolders;
      expect(approvedFolders).toEqual([]);
      expect(
        (yield* service.prepare("Notes/A.md")).decide(linked, "linked-absolute")
          .approved,
      ).toBe(false);
    }),
  );

  it.effect("announces the approved folders after each change", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const changes = yield* Stream.runCollect(
        service.approvedFoldersChanges.pipe(Stream.take(3)),
      ).pipe(Effect.forkChild({ startImmediately: true }));

      yield* service.approveFolder(outsideDir);
      yield* service.approveFolder(outsideDir);
      yield* service.revokeFolder(outsideDir);

      const changesResult = yield* Fiber.join(changes);
      expect(changesResult).toEqual([[], [outsideDir], []]);
    }),
  );

  it.effect(
    "ends the approved folders and skip streams when the layer closes",
    () =>
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const { service } = yield* makeService().pipe(Scope.provide(scope));
        const changes = yield* Stream.runCollect(
          service.approvedFoldersChanges,
        ).pipe(Effect.forkChild({ startImmediately: true }));
        const skips = yield* Stream.runCollect(service.skipped).pipe(
          Effect.forkChild({ startImmediately: true }),
        );

        yield* Scope.close(scope, Exit.void);

        const changesResult = yield* Fiber.join(changes);
        expect(changesResult).toEqual([[]]);
        const skipsResult = yield* Fiber.join(skips);
        expect(skipsResult).toEqual([]);
      }),
  );

  it.effect(
    "keeps an approval across a restart, and out of another vault",
    () =>
      Effect.gen(function* () {
        const storage = new MemoryDeviceStorage();
        const granted = yield* makeService({ storage });
        yield* granted.service.approveFolder(outsideDir);
        const linked = yield* makeFile(outsideDir, "scan.pdf");

        const restarted = yield* makeService({ storage });
        const approvedFolders = yield* restarted.service.approvedFolders;
        expect(approvedFolders).toEqual([outsideDir]);
        expect(
          (yield* restarted.service.prepare("Notes/A.md")).decide(
            linked,
            "linked-absolute",
          ).approved,
        ).toBe(true);

        const otherVault = yield* makeService({
          storage: new MemoryDeviceStorage(),
        });
        const approvedFolders2 = yield* otherVault.service.approvedFolders;
        expect(approvedFolders2).toEqual([]);
      }),
  );

  it.effect(
    "starts with no approved folder when the device storage refuses the read",
    () =>
      Effect.gen(function* () {
        const storage = new MemoryDeviceStorage();
        storage.loadLocalStorage = () => {
          throw new Error("The storage is locked");
        };
        const { service } = yield* makeService({ storage });

        const approvedFolders = yield* service.approvedFolders;
        expect(approvedFolders).toEqual([]);
      }),
  );

  it.effect(
    "stops matching an approved folder replaced by a link to another location",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const linked = yield* makeFile(outsideDir, "scan.pdf");
        yield* service.approveFolder(outsideDir);
        expect(
          (yield* service.prepare("Notes/A.md")).decide(
            linked,
            "linked-absolute",
          ).approved,
        ).toBe(true);

        const elsewhere = join(dataDir, "elsewhere");
        const inElsewhere = yield* makeFile(elsewhere, "scan.pdf");
        yield* Effect.promise(async () => {
          await rm(outsideDir, { recursive: true });
          await symlink(elsewhere, outsideDir);
        });

        const batch = yield* service.prepare("Notes/A.md");
        expect(batch.decide(linked, "linked-absolute").approved).toBe(false);
        expect(batch.decide(inElsewhere, "linked-absolute").approved).toBe(
          false,
        );
      }),
  );

  it.effect.skipIf(!TEMP_FOLDS_CASE)(
    "keeps one record for one folder approved in two letter cases",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const folder = join(dataDir, "CaseDir");
        yield* Effect.promise(() => mkdir(folder));

        const approveFolderResult = yield* service.approveFolder(folder);
        expect(approveFolderResult).toBe(folder);
        const approveFolderResult2 = yield* service.approveFolder(
          join(dataDir, "casedir"),
        );
        expect(approveFolderResult2).toBe(folder);
        const approvedFolders = yield* service.approvedFolders;
        expect(approvedFolders).toEqual([folder]);
      }),
  );

  it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "drops a root it may not read, and logs why",
    () =>
      Effect.gen(function* () {
        const locked = join(dataDir, "locked");
        yield* Effect.promise(() =>
          mkdir(join(locked, "base"), { recursive: true }),
        );
        yield* Effect.acquireRelease(
          Effect.promise(() => chmod(locked, 0o000)),
          () => Effect.promise(() => chmod(locked, 0o755)),
        );
        const records: {
          message: unknown;
          annotations: Record<string, unknown>;
        }[] = [];
        const capture = Logger.make(({ message, fiber }) => {
          records.push({
            message,
            annotations: fiber.getRef(References.CurrentLogAnnotations),
          });
        });

        const { service } = yield* makeService({
          baseAttachmentPath: join(locked, "base"),
        }).pipe(Effect.provide(Logger.layer([capture])));
        const linked = join(locked, "base", "paper.pdf");

        expect(
          (yield* service.prepare("Notes/A.md")).decide(linked, "linked-base")
            .approved,
        ).toBe(false);
        const annotations: unknown = expect.objectContaining({
          reason: "PermissionDenied",
        });
        expect(records).toContainEqual(
          expect.objectContaining({ annotations }),
        );
      }),
  );

  it.effect("grants nothing for a folder that does not resolve", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();

      const approveFolderResult = yield* service.approveFolder(
        join(dataDir, "gone"),
      );
      expect(approveFolderResult).toBeNull();
      const approvedFolders = yield* service.approvedFolders;
      expect(approvedFolders).toEqual([]);
    }),
  );
});
