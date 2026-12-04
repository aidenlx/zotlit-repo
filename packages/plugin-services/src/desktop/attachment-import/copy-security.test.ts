import { it } from "@effect/vitest";
import { Effect, Logger, References } from "effect";
import {
  lstat,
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
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import { reflink } from "@zotlit/obsidian-desktop/reflink.ts";

import { attachmentImportFixture } from "./__fixtures__.ts";
import type { AttachmentImport } from "./service.ts";
import type { SourceOrigin } from "./source.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";

interface ConfirmationHook {
  readonly step: "stat" | "open";
  readonly path: string;
  readonly run: () => Promise<void>;
}

let afterConfirmation: ConfirmationHook | null = null;

const confirmed = (step: ConfirmationHook["step"], path: string) =>
  Effect.promise(async () => {
    const hook = afterConfirmation;
    if (hook?.step !== step || hook.path !== path) return;
    afterConfirmation = null;
    await hook.run();
  });

const fileSystem = layerNodeFileSystemWith((fs) => ({
  stat: (path) => fs.stat(path).pipe(Effect.tap(() => confirmed("stat", path))),
  open: (path, options) =>
    fs.open(path, options).pipe(Effect.tap(() => confirmed("open", path))),
}));

vi.mock("@zotlit/obsidian-desktop/reflink.ts", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@zotlit/obsidian-desktop/reflink.ts")
    >();
  return { ...actual, reflink: vi.fn(actual.reflink) };
});

let dir: string;
let vaultDir: string;
let attachmentsDir: string;
let dataDir: string;
let storageDir: string;
let baseDir: string;
let approvedDir: string;

function makeService(zoteroDataDir = dataDir) {
  return attachmentImportFixture({
    defaults: platformDefaults,
    dataDir: zoteroDataDir,
    baseAttachmentPath: baseDir,
    basePath: vaultDir,
    fileSystem,
  }).pipe(Effect.map(({ service }) => service));
}

const importSource = Effect.fnUntraced(function* (
  service: AttachmentImport["Service"],
  source: string,
  opts?: { origin?: SourceOrigin; vaultName?: string },
) {
  const batch = yield* service.prepare("Notes/A.md");
  batch.resolveLink({
    source: batch.decide(source, opts?.origin ?? "storage"),
    vaultName: opts?.vaultName ?? "IMG-image.png",
  })();
  return yield* batch.flush;
});

const fsStep = <A>(step: () => Promise<A>) => Effect.promise(() => step());

beforeEach(async () => {
  vi.clearAllMocks();
  afterConfirmation = null;
  dir = await realpath(
    await mkdtemp(join(tmpdir(), "zotlit-attachment-import-security-")),
  );
  vaultDir = join(dir, "vault");
  attachmentsDir = join(vaultDir, "Attachments");
  dataDir = join(dir, "zotero");
  storageDir = join(dataDir, "storage");
  baseDir = join(dir, "linked");
  approvedDir = join(dir, "approved");
  await mkdir(attachmentsDir, { recursive: true });
  await mkdir(storageDir, { recursive: true });
  await mkdir(baseDir);
  await mkdir(approvedDir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("AttachmentImport copy-time confirmation", () => {
  it.effect(
    "refuses a symbolic link inside a trusted root that points outside it",
    () =>
      Effect.gen(function* () {
        const outside = join(dir, "outside.txt");
        const source = join(storageDir, "escape.png");
        yield* fsStep(async () => {
          await writeFile(outside, "secret");
          await symlink(outside, source);
        });

        const service = yield* makeService();
        const importReport = yield* importSource(service, source);

        expect(importReport).toMatchObject({ copied: 0, refused: 1 });
        const fsStepResult = yield* fsStep(() => readdir(attachmentsDir));
        expect(fsStepResult).toEqual([]);
      }),
  );

  it.effect(
    "logs a refusal with its origin and reason, and without the location",
    () =>
      Effect.gen(function* () {
        const outside = join(dir, "outside.txt");
        const source = join(storageDir, "escape.png");
        yield* fsStep(async () => {
          await writeFile(outside, "secret");
          await symlink(outside, source);
        });
        const records: {
          level: string;
          message: unknown;
          annotations: Record<string, unknown>;
        }[] = [];
        const capture = Logger.make(({ logLevel, message, fiber }) => {
          records.push({
            level: logLevel,
            message,
            annotations: fiber.getRef(References.CurrentLogAnnotations),
          });
        });

        const service = yield* makeService();
        yield* importSource(service, source).pipe(
          Effect.provide(Logger.layer([capture])),
        );

        const refusal = records.find((record) =>
          JSON.stringify(record.message).includes("Refused attachment source"),
        );
        expect(refusal).toMatchObject({
          level: "Warn",
          annotations: { origin: "storage", reason: "escaped-root" },
        });
        expect(JSON.stringify(refusal)).not.toContain(source);
        expect(JSON.stringify(refusal)).not.toContain(outside);
      }),
  );

  it.effect(
    "refuses a symbolic link inside an approved folder that points outside it",
    () =>
      Effect.gen(function* () {
        const outside = join(dir, "outside.txt");
        const source = join(approvedDir, "escape.pdf");
        yield* fsStep(async () => {
          await writeFile(outside, "secret");
          await symlink(outside, source);
        });
        const service = yield* makeService();
        yield* service.approveFolder(approvedDir);

        const result = yield* importSource(service, source, {
          origin: "linked-absolute",
          vaultName: "escape.pdf",
        });

        expect(result).toMatchObject({ copied: 0, refused: 1 });
        const fsStepResult = yield* fsStep(() => readdir(attachmentsDir));
        expect(fsStepResult).toEqual([]);
      }),
  );

  it.effect(
    "refuses a source that is a directory rather than a regular file",
    () =>
      Effect.gen(function* () {
        const source = join(storageDir, "IMG12345");
        yield* fsStep(() => mkdir(source));

        const service = yield* makeService();
        const importReport = yield* importSource(service, source);

        expect(importReport).toMatchObject({ copied: 0, refused: 1 });
        const fsStepResult = yield* fsStep(() => readdir(attachmentsDir));
        expect(fsStepResult).toEqual([]);
      }),
  );

  it.effect("counts a source that is gone as missing rather than refused", () =>
    Effect.gen(function* () {
      const service = yield* makeService();
      const result = yield* importSource(
        service,
        join(storageDir, "never-written.png"),
      );

      expect(result).toMatchObject({ copied: 0, missing: 1, refused: 0 });
    }),
  );

  it.effect(
    "counts a source under a file where a folder belongs as missing",
    () =>
      Effect.gen(function* () {
        yield* fsStep(() => writeFile(join(storageDir, "IMG12345"), "file"));

        const service = yield* makeService();
        const result = yield* importSource(
          service,
          join(storageDir, "IMG12345", "image.png"),
        );

        expect(result).toMatchObject({ copied: 0, missing: 1, refused: 0 });
      }),
  );

  it.effect("refuses a source whose links form a cycle", () =>
    Effect.gen(function* () {
      const source = join(storageDir, "loop.png");
      yield* fsStep(() => symlink(source, source));

      const service = yield* makeService();
      const importReport = yield* importSource(service, source);

      expect(importReport).toMatchObject({ copied: 0, missing: 0, refused: 1 });
    }),
  );

  it.effect("copies a source the confirmation accepts", () =>
    Effect.gen(function* () {
      const source = join(storageDir, "image.png");
      yield* fsStep(() => writeFile(source, "image"));

      const service = yield* makeService();
      const importReport = yield* importSource(service, source);

      expect(importReport).toMatchObject({ copied: 1, refused: 0 });
      const fsStepResult = yield* fsStep(() =>
        readFile(join(attachmentsDir, "IMG-image.png"), "utf8"),
      );
      expect(fsStepResult).toBe("image");
    }),
  );
});

describe("AttachmentImport copy strategy by origin", () => {
  it.effect(
    "writes the bytes confirmed for a linked file, not those of a source swapped afterwards",
    () =>
      Effect.gen(function* () {
        const source = join(baseDir, "paper.pdf");
        yield* fsStep(() => writeFile(source, "confirmed"));
        afterConfirmation = {
          step: "open",
          path: source,
          run: async () => {
            await rm(source);
            await writeFile(source, "substituted");
          },
        };

        const service = yield* makeService();
        const importReport = yield* importSource(service, source, {
          origin: "linked-base",
          vaultName: "paper.pdf",
        });

        expect(importReport).toMatchObject({
          copied: 1,
          missing: 0,
          refused: 0,
        });
        const fsStepResult = yield* fsStep(() => readFile(source, "utf8"));
        expect(fsStepResult).toBe("substituted");
        const copiedText = yield* fsStep(() =>
          readFile(join(attachmentsDir, "paper.pdf"), "utf8"),
        );
        expect(copiedText).toBe("confirmed");
      }),
  );

  it.effect(
    "reads a linked file through its descriptor rather than cloning its path",
    () =>
      Effect.gen(function* () {
        const source = join(baseDir, "paper.pdf");
        yield* fsStep(() => writeFile(source, "linked"));

        const service = yield* makeService();
        const importReport = yield* importSource(service, source, {
          origin: "linked-base",
          vaultName: "paper.pdf",
        });

        expect(importReport).toMatchObject({ copied: 1 });
        expect(reflink).not.toHaveBeenCalled();
        const fsStepResult = yield* fsStep(() =>
          readFile(join(attachmentsDir, "paper.pdf"), "utf8"),
        );
        expect(fsStepResult).toBe("linked");
      }),
  );

  it.effect(
    "still reflinks a Zotero-managed source, from its confirmed canonical path",
    () =>
      Effect.gen(function* () {
        const source = join(storageDir, "image.png");
        const linkedDataDir = join(dir, "zotero-link");
        yield* fsStep(async () => {
          await writeFile(source, "image");
          await symlink(dataDir, linkedDataDir);
        });

        const service = yield* makeService(linkedDataDir);
        const importSourceResult = yield* importSource(
          service,
          join(linkedDataDir, "storage", "image.png"),
        );
        expect(importSourceResult).toMatchObject({ copied: 1 });

        expect(reflink).toHaveBeenCalledExactlyOnceWith(
          source,
          expect.stringContaining(".zotlit-tmp"),
        );
      }),
  );

  it.effect(
    "counts a Zotero-managed source removed after confirmation as missing, without aborting the batch",
    () =>
      Effect.gen(function* () {
        const removed = join(storageDir, "removed.png");
        const kept = join(storageDir, "kept.png");
        yield* fsStep(async () => {
          await writeFile(removed, "image");
          await writeFile(kept, "image");
        });
        afterConfirmation = {
          step: "stat",
          path: removed,
          run: () => rm(removed),
        };

        const service = yield* makeService();
        const batch = yield* service.prepare("Notes/A.md");
        for (const [path, vaultName] of [
          [removed, "removed.png"],
          [kept, "kept.png"],
        ] as const) {
          batch.resolveLink({
            source: batch.decide(path, "storage"),
            vaultName,
          })();
        }

        const flushResult = yield* batch.flush;
        expect(flushResult).toMatchObject({
          copied: 1,
          missing: 1,
          refused: 0,
        });
        const fsStepResult = yield* fsStep(() => readdir(attachmentsDir));
        expect(fsStepResult).toEqual(["kept.png"]);
      }),
  );
});

describe("AttachmentImport destination protection", () => {
  it.effect(
    "rejects an existing symbolic link at the destination without writing through it",
    () =>
      Effect.gen(function* () {
        const source = join(storageDir, "image.png");
        const outsideTarget = join(dir, "outside.txt");
        const dest = join(attachmentsDir, "IMG-image.png");
        yield* fsStep(async () => {
          await writeFile(source, "image");
          await writeFile(outsideTarget, "untouched");
          await symlink(outsideTarget, dest);
        });

        const service = yield* makeService();
        const error = yield* Effect.flip(importSource(service, source));

        expect(error._tag).toBe("AttachmentCopyError");
        const fsStepResult = yield* fsStep(() =>
          readFile(outsideTarget, "utf8"),
        );
        expect(fsStepResult).toBe("untouched");
        expect((yield* fsStep(() => lstat(dest))).isSymbolicLink()).toBe(true);
      }),
  );

  it.effect("leaves no temporary file behind after an interrupted copy", () =>
    Effect.gen(function* () {
      const source = join(storageDir, "image.png");
      yield* fsStep(async () => {
        await writeFile(source, "image");
        await mkdir(join(attachmentsDir, "IMG-image.png"));
      });

      const service = yield* makeService();
      const error = yield* Effect.flip(importSource(service, source));

      expect(error._tag).toBe("AttachmentCopyError");
      const entries = yield* fsStep(() => readdir(attachmentsDir));
      expect(entries.filter((name) => name.endsWith(".zotlit-tmp"))).toEqual(
        [],
      );
    }),
  );
});
