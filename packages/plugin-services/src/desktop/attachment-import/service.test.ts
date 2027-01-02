import type {
  AttachmentImport,
  SourceOrigin,
} from "#obsidian/attachment-import/tag.ts";
import type { ZoteroFileRecord } from "#obsidian/zotero-files/file-record.ts";
import { it } from "@effect/vitest";
import { Effect, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { makeGraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";

import type { AttachmentImportFixtureOptions } from "./__fixtures__/attachment-import.ts";
import {
  attachmentImportFixture,
  noteImage,
  refusedProblems,
} from "./__fixtures__/attachment-import.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";
import { LibrarySource } from "#obsidian/library-source/tag.ts";
import { UNRECORDED_ZOTERO_FILE } from "#obsidian/zotero-files/file-record.ts";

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

const refusedLinkedFile = Effect.fnUntraced(function* (
  service: AttachmentImport["Service"],
  path: string,
  origin: SourceOrigin = "linked-absolute",
) {
  const batch = yield* service.prepare("Notes/A.md");
  batch.link(noteImage(path, { origin }))();
  return yield* refusedProblems(batch);
});

const TO_DOWNLOAD: ZoteroFileRecord = {
  ...UNRECORDED_ZOTERO_FILE,
  whenAbsent: "not-downloaded",
  downloadPending: true,
};

beforeEach(async () => {
  dataDir = await realpath(
    await mkdtemp(join(tmpdir(), "zotlit-attachment-import-")),
  );
  storageDir = join(dataDir, "storage");
  baseDir = join(dataDir, "base");
  outsideDir = join(dataDir, "outside");
  vaultDir = join(dataDir, "vault");
  attachmentsDir = join(vaultDir, "Attachments");
  await Promise.all(
    [storageDir, baseDir, outsideDir, attachmentsDir].map((dir) =>
      mkdir(dir, { recursive: true }),
    ),
  );
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe("AttachmentImport", () => {
  it.effect(
    "reads no Zotero folder while the graph builds, and reads them all after the plugin has started",
    () =>
      Effect.gen(function* () {
        const graph = makeGraphBuilt();
        const { service } = yield* makeService({ graph: graph.layer });
        const storageOf = service.rootsChanges.pipe(
          Stream.map((roots) => roots.storage),
          Stream.filter((storage) => storage !== null),
          Stream.runHead,
        );
        yield* TestClock.withLive(Effect.sleep("10 millis"));
        const before = yield* Stream.runHead(service.rootsChanges);
        expect(Option.getOrThrow(before).storage).toBeNull();
        graph.settle();
        const after = yield* storageOf;
        expect(Option.isSome(after)).toBe(true);
      }),
  );

  it.effect(
    "imports a file of an approved folder for a note that the researcher makes before the plugin has started",
    () =>
      Effect.gen(function* () {
        const storage = new MemoryDeviceStorage();
        const granted = yield* makeService({ storage });
        yield* granted.service.approveFolder(outsideDir);
        const linked = yield* makeFile(outsideDir, "scan.pdf");

        const graph = makeGraphBuilt();
        const { service } = yield* makeService({ storage, graph: graph.layer });
        const batch = yield* service.prepare("Notes/A.md");

        batch.link(noteImage(linked, { origin: "linked-absolute" }))();
        const refused = yield* refusedProblems(batch);
        expect(refused).toEqual([]);
      }),
  );

  it.effect(
    "tells that the approved folders are not read yet, then gives them",
    () =>
      Effect.gen(function* () {
        const storage = new MemoryDeviceStorage();
        const granted = yield* makeService({ storage });
        yield* granted.service.approveFolder(outsideDir);

        const graph = makeGraphBuilt();
        const { service } = yield* makeService({ storage, graph: graph.layer });
        const states = yield* Stream.runCollect(
          service.changes.pipe(Stream.take(3)),
        ).pipe(Effect.forkChild({ startImmediately: true }));
        graph.settle();
        const seen = yield* Fiber.join(states);
        expect(seen).toEqual([
          { state: "waiting" },
          { state: "running" },
          { state: "ready", value: [outsideDir] },
        ]);
      }),
  );

  it.effect(
    "refuses a file outside every approved folder, names the folder, and copies nothing of the note",
    () =>
      Effect.gen(function* () {
        const { service, vault } = yield* makeService();
        vault.newLinkFormat = "shortest";
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        const outside = yield* makeFile(outsideDir, "elsewhere.pdf");

        batch.link(noteImage(stored))();
        const link = batch.link(
          noteImage(outside, { key: "LNKD2345", origin: "linked-absolute" }),
        );
        expect(link()).toBe("[[elsewhere.pdf]]");

        const refused = yield* refusedProblems(batch);
        expect(refused).toEqual([
          { reason: "folder-not-approved", folder: outsideDir },
        ]);
        const importedResult = yield* imported;
        expect(importedResult).toEqual({});
      }),
  );

  it.effect(
    "names each file that is absent, with what Zotero knows about it",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");

        batch.link(
          noteImage(join(storageDir, "AAAA2222/a.png"), {
            key: "AAAA2222",
            record: TO_DOWNLOAD,
          }),
        )();
        batch.link(noteImage(join(storageDir, "BBBB2222/b.png")))();

        const refused = yield* refusedProblems(batch);
        expect(refused).toEqual([
          { reason: "not-downloaded" },
          { reason: "missing" },
        ]);
      }),
  );

  it.effect("refuses a file that Zotero still has to update", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const batch = yield* service.prepare("Notes/A.md");
      const stored = yield* makeFile(storageDir, "IMG12345/image.png");
      batch.link(
        noteImage(stored, {
          record: TO_DOWNLOAD,
        }),
      )();

      const refused = yield* refusedProblems(batch);
      expect(refused).toEqual([{ reason: "outdated" }]);
      const importedResult = yield* imported;
      expect(importedResult).toEqual({});
    }),
  );

  it.effect(
    "keeps an image that the vault already has when the file is not here",
    () =>
      Effect.gen(function* () {
        const { service, vault } = yield* makeService();
        vault.add("Attachments/IMG-image.png");
        const batch = yield* service.prepare("Notes/A.md");
        batch.link(
          noteImage(join(storageDir, "IMG12345/image.png"), {
            vaultName: "IMG-image.png",
          }),
        )();

        const refused = yield* refusedProblems(batch);
        expect(refused).toEqual([]);
      }),
  );

  it.effect.each([
    { images: "copy", onDisk: "no file" },
    { images: "copy", onDisk: "an older file" },
    { images: "link", onDisk: "no file" },
  ] as const)(
    "has Zotero download the image that the note shows ($images, $onDisk)",
    ({ images, onDisk }) =>
      Effect.gen(function* () {
        const shown = join(storageDir, "IMG12345", "image.png");
        if (onDisk === "an older file")
          yield* makeFile(storageDir, "IMG12345/image.png");
        const asked: string[] = [];
        const { service, vault } = yield* makeService({
          images,
          downloadAnswer: (key) => {
            asked.push(key);
            mkdirSync(join(storageDir, "IMG12345"), { recursive: true });
            writeFileSync(shown, "downloaded");
            return UNRECORDED_ZOTERO_FILE;
          },
        });
        const batch = yield* service.prepare("Notes/A.md");
        const pending = (key: string, vaultName: string) =>
          noteImage(join(storageDir, key, "image.png"), {
            key,
            vaultName,
            record: TO_DOWNLOAD,
          });
        batch.link(pending("IMG12345", "image.png"))();
        batch.link(pending("DRPP2345", "dropped.png"));
        if (images === "copy") {
          vault.add("Attachments/had.png");
          batch.link(pending("HADD2345", "had.png"))();
        }

        yield* batch.commit();

        expect(asked).toEqual(["IMG12345"]);
        const copied = yield* imported;
        expect(copied).toEqual(
          images === "copy" ? { "image.png": "downloaded" } : {},
        );
      }),
  );

  it.effect.each(["copy", "link"] as const)(
    "refuses an image whose download Zotero did not end, also when a file is there (%s)",
    (images) =>
      Effect.gen(function* () {
        const shown = join(storageDir, "IMG12345", "image.png");
        const { service } = yield* makeService({
          images,
          downloadAnswer: () => {
            mkdirSync(join(storageDir, "IMG12345"), { recursive: true });
            writeFileSync(shown, "not known");
            return TO_DOWNLOAD;
          },
        });
        const batch = yield* service.prepare("Notes/A.md");
        batch.link(noteImage(shown, { record: TO_DOWNLOAD }))();
        const problems = yield* refusedProblems(batch);
        expect(problems).toEqual([{ reason: "outdated" }]);
        const copied = yield* imported;
        expect(copied).toEqual({});
      }),
  );

  it.effect("gives the URL of a file that Zotero renamed for a link", () =>
    Effect.gen(function* () {
      const folder = join(storageDir, "IMG12345");
      const { service } = yield* makeService({
        images: "link",
        downloadAnswer: () => {
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, "a long.png"), "downloaded");
          return { ...UNRECORDED_ZOTERO_FILE, fileName: "a long.png" };
        },
      });
      const batch = yield* service.prepare("Notes/A.md");
      const link = batch.link(
        noteImage(join(folder, "a long name.png"), { record: TO_DOWNLOAD }),
      )();
      const newUrls = yield* batch.commit();
      expect(newUrls.size).toBe(1);
      const [[before, now]] = [...newUrls] as [[string, string]];
      expect(link).toContain(`(${before})`);
      expect(now).toBe(pathToFileURL(join(folder, "a long.png")).href);
    }),
  );

  it.effect.each(["copy", "link"] as const)(
    "imports no image after the user cancels the download of one (%s)",
    (images) =>
      Effect.gen(function* () {
        const { service, vault } = yield* makeService({
          images,
          downloadAnswer: () => {
            vault.add("Attachments/image.png");
            return "cancelled";
          },
        });
        const batch = yield* service.prepare("Notes/A.md");
        const here = yield* makeFile(storageDir, "HERE2345/here.png");
        batch.link(noteImage(here, { key: "HERE2345" }))();
        const shown = join(storageDir, "IMG12345", "image.png");
        batch.link(noteImage(shown, { record: TO_DOWNLOAD }))();
        const error = yield* Effect.flip(batch.commit());
        expect(error._tag).toBe("ZoteroDownloadCancelled");
        const copied = yield* imported;
        expect(copied).toEqual({});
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

      const before = yield* refusedLinkedFile(service, linked, "linked-base");
      expect(before).toEqual([{ reason: "missing" }]);

      yield* moveZotero(
        { dataDir, baseAttachmentPath: movedBase },
        { announce: false },
      );

      const after = yield* refusedLinkedFile(service, linked, "linked-base");
      expect(after).toEqual([]);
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
        batch.link(noteImage(stored))();
        const before = yield* refusedProblems(batch);
        expect(before).toEqual([{ reason: "missing" }]);
        const rebuilt = yield* service.rootsChanges.pipe(
          Stream.filter(
            ({ storage }) =>
              storage?.declared === join(movedDataDir, "storage"),
          ),
          Stream.runHead,
          Effect.forkChild({ startImmediately: true }),
        );

        yield* moveZotero({ dataDir: movedDataDir, baseAttachmentPath: null });
        yield* Fiber.join(rebuilt);
        const after = yield* refusedProblems(batch);
        expect(after).toEqual([]);
      }),
  );

  it.effect(
    "imports through a Zotero data directory that is itself a symbolic link",
    () =>
      Effect.gen(function* () {
        const linkedDataDir = join(dataDir, "link-to-data");
        const realDataDir = join(dataDir, "real-data");
        yield* makeFile(realDataDir, "storage/IMG12345/image.png");
        yield* Effect.promise(() => symlink(realDataDir, linkedDataDir));

        const { service } = yield* makeService({ dataDir: linkedDataDir });
        const batch = yield* service.prepare("Notes/A.md");
        batch.link(
          noteImage(join(linkedDataDir, "storage/IMG12345/image.png")),
        )();

        yield* batch.commit();
        const importedResult = yield* imported;
        expect(importedResult).toEqual({
          "image.png": "storage/IMG12345/image.png",
        });
      }),
  );

  it.effect("queues nothing until the link is rendered", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const batch = yield* service.prepare("Notes/A.md");
      const stored = yield* makeFile(storageDir, "IMG12345/image.png");
      batch.link(noteImage(stored));
      batch.link(noteImage(join(storageDir, "GONE2345/gone.png")));

      const refused = yield* refusedProblems(batch);
      expect(refused).toEqual([]);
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
        const link = batch.link(noteImage(stored));
        yield* batch.commit();
        expect(vault.folders.has("NewFolder")).toBe(false);

        link();
        yield* batch.commit();
        expect(vault.folders.has("NewFolder")).toBe(true);
      }),
  );

  it.effect(
    "fails the flush when a file holds the attachment folder's path",
    () =>
      Effect.gen(function* () {
        const { service, vault } = yield* makeService({ folderPath: "Taken" });
        vault.add("Taken");
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        batch.link(noteImage(stored))();

        const error = yield* Effect.flip(batch.commit());

        expect(error).toMatchObject({
          _tag: "VaultFolderBlockedError",
          path: "Taken",
        });
        const readdirResult = yield* Effect.promise(() => readdir(vaultDir));
        expect(readdirResult).toEqual(["Attachments"]);
      }),
  );

  it.effect(
    "reduces a hostile attachment filename to a single segment inside the attachment folder",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");
        const stored = yield* makeFile(storageDir, "IMG12345/evil.png");
        batch.link(
          noteImage(stored, { vaultName: "../../../../etc/passwd" }),
        )();

        yield* batch.commit();
        const importedResult = yield* imported;
        expect(Object.values(importedResult)).toEqual(["IMG12345/evil.png"]);
        const readdirResult = yield* Effect.promise(() => readdir(vaultDir));
        expect(readdirResult).toEqual(["Attachments"]);
      }),
  );
});

describe("AttachmentImport link mode", () => {
  it.effect("returns a file URI link when import is disabled", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService({ images: "link" });
      const batch = yield* service.prepare("Notes/A.md");
      const image = yield* makeFile(outsideDir, "image.png");

      const link = batch.link(noteImage(image, { origin: "linked-absolute" }));
      expect(link()).toBe(`[image.png](${pathToFileURL(image).href})`);

      const refused = yield* refusedProblems(batch);
      expect(refused).toEqual([]);
      const importedResult = yield* imported;
      expect(importedResult).toEqual({});
    }),
  );

  it.effect("refuses a file that is not on this computer", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService({ images: "link" });
      const batch = yield* service.prepare("Notes/A.md");
      batch.link(noteImage(join(storageDir, "IMG12345/image.png")))();

      const refused = yield* refusedProblems(batch);
      expect(refused).toEqual([{ reason: "missing" }]);
    }),
  );
});

describe("AttachmentImport with no local Zotero folder", () => {
  it.effect.each(["copy", "link"] as const)(
    "refuses an image when images are set to %s",
    (images) =>
      Effect.gen(function* () {
        const { service } = yield* makeService({ images });
        const batch = yield* service.prepare("Notes/A.md");
        batch.link(noteImage(null))();

        const refused = yield* refusedProblems(batch);
        expect(refused).toEqual([{ reason: "no-local-files" }]);
      }).pipe(
        Effect.provideService(
          LibrarySource,
          stubService<LibrarySource["Service"]>("LibrarySource", {
            active: "web-api",
          }),
        ),
      ),
  );
});

describe("AttachmentImport approved folders", () => {
  it.effect("imports an absolute linked file once its folder is approved", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const linked = yield* makeFile(outsideDir, "scan.pdf");
      const refused = yield* refusedLinkedFile(service, linked);
      expect(refused).toEqual([
        { reason: "folder-not-approved", folder: outsideDir },
      ]);

      yield* service.approveFolder(outsideDir);

      const approved = yield* refusedLinkedFile(service, linked);
      expect(approved).toEqual([]);
    }),
  );

  it.effect(
    "imports a file that Zotero names by a link to an approved folder",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const linkedDir = join(dataDir, "link-to-outside");
        yield* makeFile(outsideDir, "scan.png");
        yield* Effect.promise(() => symlink(outsideDir, linkedDir));
        yield* service.approveFolder(linkedDir);

        const batch = yield* service.prepare("Notes/A.md");
        batch.link(
          noteImage(join(linkedDir, "scan.png"), { origin: "linked-absolute" }),
        )();
        yield* batch.commit();

        const importedResult = yield* imported;
        expect(importedResult).toEqual({ "scan.png": "scan.png" });
      }),
  );

  it.effect(
    "imports a file of a linked folder inside an approved folder once the linked folder is approved",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const approvedDir = join(dataDir, "papers");
        const linkedDir = join(approvedDir, "scans");
        yield* makeFile(outsideDir, "scan.png");
        yield* Effect.promise(async () => {
          await mkdir(approvedDir);
          await symlink(outsideDir, linkedDir);
        });
        const linked = join(linkedDir, "scan.png");

        yield* service.approveFolder(approvedDir);
        const before = yield* refusedLinkedFile(service, linked);
        expect(before).toEqual([
          { reason: "folder-not-approved", folder: linkedDir },
        ]);

        yield* service.approveFolder(linkedDir);
        const after = yield* refusedLinkedFile(service, linked);
        expect(after).toEqual([]);
        const importedResult = yield* imported;
        expect(importedResult).toEqual({ "scan.png": "scan.png" });
      }),
  );

  it.effect(
    "tells that a file is gone when Zotero names it by a link to an approved folder",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const linkedDir = join(dataDir, "link-to-outside");
        yield* Effect.promise(() => symlink(outsideDir, linkedDir));
        yield* service.approveFolder(linkedDir);

        const refused = yield* refusedLinkedFile(
          service,
          join(linkedDir, "gone.png"),
        );

        expect(refused).toEqual([{ reason: "missing" }]);
      }),
  );

  it.effect("stops importing from a folder whose approval is taken back", () =>
    Effect.gen(function* () {
      const { service } = yield* makeService();
      const linked = yield* makeFile(outsideDir, "scan.pdf");
      yield* service.approveFolder(outsideDir);

      yield* service.revokeFolder((yield* service.wait)[0]!);

      const approvedFolders = yield* service.wait;
      expect(approvedFolders).toEqual([]);
      const refused = yield* refusedLinkedFile(service, linked);
      expect(refused).toEqual([
        { reason: "folder-not-approved", folder: outsideDir },
      ]);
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
        const approvedFolders = yield* restarted.service.wait;
        expect(approvedFolders).toEqual([outsideDir]);
        const refused = yield* refusedLinkedFile(restarted.service, linked);
        expect(refused).toEqual([]);

        const otherVault = yield* makeService({
          storage: new MemoryDeviceStorage(),
        });
        const otherVaultFolders = yield* otherVault.service.wait;
        expect(otherVaultFolders).toEqual([]);
      }),
  );

  it.effect(
    "tells why the approved folders are unreadable, and takes a new approval",
    () =>
      Effect.gen(function* () {
        const storage = new MemoryDeviceStorage();
        storage.loadLocalStorage = () => {
          throw new Error("The storage is locked");
        };
        const { service } = yield* makeService({ storage });

        const error = yield* Effect.flip(service.wait);
        expect(error.message).toContain("The storage is locked");
        const stored = yield* makeFile(storageDir, "IMG12345/image.png");
        const refused = yield* refusedLinkedFile(service, stored, "storage");
        expect(refused).toEqual([]);

        yield* service.approveFolder(outsideDir);
        const approvedFolders = yield* service.wait;
        expect(approvedFolders).toEqual([outsideDir]);
      }),
  );

  it.effect(
    "stops matching an approved folder replaced by a link to another location",
    () =>
      Effect.gen(function* () {
        const { service } = yield* makeService();
        const linked = yield* makeFile(outsideDir, "scan.pdf");
        yield* service.approveFolder(outsideDir);
        const approved = yield* refusedLinkedFile(service, linked);
        expect(approved).toEqual([]);

        const elsewhere = join(dataDir, "elsewhere");
        const inElsewhere = yield* makeFile(elsewhere, "scan.pdf");
        yield* Effect.promise(async () => {
          await rm(outsideDir, { recursive: true });
          await symlink(elsewhere, outsideDir);
        });

        const refused = yield* refusedLinkedFile(service, linked);
        expect(refused).toEqual([
          { reason: "folder-not-approved", folder: outsideDir },
        ]);
        const refusedElsewhere = yield* refusedLinkedFile(service, inElsewhere);
        expect(refusedElsewhere).toEqual([
          { reason: "folder-not-approved", folder: elsewhere },
        ]);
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
        const caseVariantApproval = yield* service.approveFolder(
          join(dataDir, "casedir"),
        );
        expect(caseVariantApproval).toBe(folder);
        const approvedFolders = yield* service.wait;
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
        using logs = captureLogRecords();

        const { service } = yield* makeService({
          baseAttachmentPath: join(locked, "base"),
        });
        const linked = join(locked, "base", "paper.pdf");

        const refused = yield* refusedLinkedFile(
          service,
          linked,
          "linked-base",
        );
        expect(refused).toEqual([{ reason: "missing" }]);
        expect(logs.records.map(({ properties }) => properties)).toContainEqual(
          expect.objectContaining({ reason: "PermissionDenied" }),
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
      const approvedFolders = yield* service.wait;
      expect(approvedFolders).toEqual([]);
    }),
  );
});
