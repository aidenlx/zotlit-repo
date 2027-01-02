import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import type { CardExcerptOptions } from "#obsidian/excerpt-image/preparation.ts";
import type { ExcerptOutcome } from "#obsidian/excerpt-image/service.ts";
import { it } from "@effect/vitest";
import { Cause, Context, Effect, Exit, Fiber, Layer } from "effect";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, join, normalize } from "node:path";
import type { TAbstractFile } from "obsidian";
import { FileSystemAdapter } from "obsidian";
import { expect } from "vitest";

import { getAnnotationsByKey } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { obsidianLinks } from "@zotlit/obsidian-kit/__fixtures__/obsidian-links.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { DownloadAnswer } from "@zotlit/plugin-services/__fixtures__/zotero-file-download.ts";
import { layerZoteroDownloads } from "@zotlit/plugin-services/__fixtures__/zotero-file-download.ts";
import type { ZoteroFileProblem } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { ZoteroFileRecord } from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";
import { UNRECORDED_ZOTERO_FILE } from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";
import { layerVaultDiskOver } from "@zotlit/plugin-shell/desktop/__fixtures__/vault-disk.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import { layerExcerptPreparation } from "./prepare.ts";

import { availableOutcome } from "#__fixtures__/excerpt-image/outcome.ts";
import { bluePng, redPng } from "#__fixtures__/excerpt-image/png.ts";
import {
  effectImageResolver,
  ExcerptImageFixture,
} from "#__fixtures__/excerpt-image/service.ts";
import {
  layerZoteroDisk,
  ZOTERO_FILE_MD5,
} from "#__fixtures__/excerpt-image/zotero-disk.ts";
import { imageNameOfZotLit22 } from "#__fixtures__/excerpt-image/zotlit-2-2.ts";
import {
  fakePdfEngine,
  fakeReaderApi,
  layerReaderRefusingLoads,
  switchableReader,
} from "#__fixtures__/pdf-engine.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { PNG_FORMAT } from "#core/excerpt-image/format.ts";
import {
  ExcerptPreparation,
  renderUntilNoDrafts,
} from "#obsidian/excerpt-image/preparation.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";

const SEED = `
  insert into version (schema, version) values ('userdata', 129);
  insert into libraries (libraryID, type, version, clientVersion) values (1, 'user', 0, 12);
  insert into settings (setting, key, value) values
    ('account', 'userID', 42),
    ('account', 'localUserKey', 'LOCALKEY'),
    ('localAPI', 'serverID', 'SERVER000001');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (1, 1, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'RUGIER24'),
    (2, 2, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'RGRPDF24'),
    (3, 4, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'FDRFQ7C2');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
    values (2, 1, 0, 'application/pdf', 'storage:paper.pdf');
  insert into itemAnnotations (itemID, parentItemID, type, color, pageLabel, position)
    values (3, 2, 3, '#ffd400', '1', '{"pageIndex":0,"rects":[[0,0,10,10]]}');
`;

const PDF_MD5 = ZOTERO_FILE_MD5;

const syncedSeed = (md5: string) => `${SEED}
  update itemAttachments set storageHash = '${md5}', storageModTime = 1700000000000;
`;

const SERVER_HAS_PDF = `
  create table syncCache (libraryID, key, syncObjectTypeID, version, data);
  insert into syncCache
    select libraryID, key, 3, version, '{"data":{"md5":"${PDF_MD5}"}}'
    from items where key = 'RGRPDF24';
`;

const REPLICA_SEED = `
  insert into version (schema, version) values ('userdata', 129);
  insert into libraries (libraryID, type, version, clientVersion) values (3, 'user', 0, 90);
  insert into settings (setting, key, value) values
    ('account', 'userID', 42),
    ('account', 'localUserKey', 'replica-1');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (11, 1, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 3, 'RUGIER24'),
    (12, 2, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 3, 'RGRPDF24'),
    (13, 4, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 3, 'FDRFQ7C2');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
    values (12, 11, 0, 'application/pdf', 'storage:paper.pdf');
  insert into itemAnnotations (itemID, parentItemID, type, color, pageLabel, position)
    values (13, 12, 3, '#ffd400', '1', '{"pageIndex":0,"rects":[[0,0,10,10]]}');
`;

const READ_OPERATIONS = [
  "AttachmentFile",
  "AttachmentSyncStates",
  "AttachmentsByKeys",
  "DatabaseIdentity",
  "Libraries",
] as const;

const PDF = "/zotero/storage/RGRPDF24/paper.pdf";
const SHORTENED_PDF = normalize("/zotero/storage/RGRPDF24/pap.pdf");
const DOWNLOADED: ZoteroFileRecord = {
  ...UNRECORDED_ZOTERO_FILE,
  syncedMd5: PDF_MD5,
  fileName: "pap.pdf",
};
const ZOTERO_IMAGE = "/zotero/cache/library/FDRFQ7C2.png";

interface Computer {
  source: LibrarySourceKind;
  zoteroFiles: readonly string[];
  reader: typeof layerReaderRefusingLoads;
  downloadAnswer?: DownloadAnswer;
}
const COMPUTER: Computer = {
  source: "file",
  zoteroFiles: [PDF],
  reader: layerReaderRefusingLoads,
};
const PHONE: Computer = { ...COMPUTER, source: "web-api", zoteroFiles: [] };

type Images = Partial<Pick<ExcerptImageFixture, "operation" | "resolve">>;

const seededFrom = Effect.fnUntraced(function* (
  seed: string,
  libraryID: number,
) {
  const client = yield* Effect.acquireRelease(
    Effect.sync(() => createClient(":memory:")),
    (db) => Effect.sync(() => db.sqlite.close()),
  );
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(seed);
  const service = yield* Effect.acquireDisposable(
    Effect.sync(() => inProcessReadsService(sharedClientOpener(client))),
  );
  const { reads } = yield* Effect.promise(() => service.ready);
  const annotations = getAnnotationsByKey(
    client,
    ["FDRFQ7C2", "FDRFQ7C3"],
    libraryID,
  );
  return { reads, annotations, annotation: annotations[0]! };
});
const seeded = seededFrom(SEED, 1);
const seededReplica = seededFrom(REPLICA_SEED, 3);

const linksBetweenFiles = (vault: MemoryVault) =>
  Object.fromEntries(
    [...vault.contents].map(([source, text]) => [
      source,
      Object.fromEntries(
        [...vault.files.keys()]
          .filter((path) => text.includes(path))
          .map((path) => [path, 1]),
      ),
    ]),
  );

const preparationOver = (
  vault: MemoryVault,
  images: Images,
  { source, zoteroFiles, reader, downloadAnswer }: Computer = COMPUTER,
) =>
  Effect.map(
    Layer.build(
      layerExcerptPreparation.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerHost({
              vault,
              metadataCache: Object.assign(new MemoryMetadataCache(), {
                clean: true,
                resolvedLinks: linksBetweenFiles(vault),
                getFirstLinkpathDest: (path: string) =>
                  vault.getFileByPath(path) ??
                  [...vault.files.values()].find(
                    (file) => basename(file.path) === path,
                  ) ??
                  null,
              }),
              fileManager: Object.assign(new MemoryFileManager(), {
                generateMarkdownLink: obsidianLinks(vault).generateMarkdownLink,
                trashFile: async (file: TAbstractFile) => {
                  vault.remove(file.path);
                  return true;
                },
              }),
            }),
            layerVaultDiskOver(vault),
            layerZoteroDisk(zoteroFiles),
            layerZoteroDownloads(downloadAnswer),
            reader,
            Layer.succeed(
              LibrarySource,
              stubService<LibrarySource["Service"]>("LibrarySource", {
                active: source,
              }),
            ),
            Layer.mock(ZoteroPref, {
              get: () => Effect.undefined,
              current: Effect.succeed(
                stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
                  dataDir: "/zotero",
                  baseAttachmentPath: null,
                }),
              ),
            }),
            Layer.succeed(
              ExcerptImageService,
              stubService<ExcerptImageService["Service"]>(
                "ExcerptImages",
                effectImageResolver(images),
              ),
            ),
          ),
        ),
      ),
    ),
    (context) => Context.get(context, ExcerptPreparation),
  );

function pendingResolve() {
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const resolve = (_request: ExcerptRequest, signal?: AbortSignal) => {
    started.resolve(signal);
    return new Promise<never>((_resolve, reject) => {
      signal?.addEventListener("abort", () =>
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error(String(signal.reason)),
        ),
      );
    });
  };
  return { started: started.promise, resolve };
}

it.effect("reads every database input before it reads the previous note", () =>
  Effect.gen(function* () {
    const { reads, annotation } = yield* seeded;
    const log: string[] = [];
    const logged: ZoteroReadsApi = new Proxy(
      stubService<ZoteroReadsApi>("ZoteroReadsApi", {}),
      {
        get(_target, key): unknown {
          const value: unknown = Reflect.get(reads, key, reads);
          if (
            typeof value !== "function" ||
            !READ_OPERATIONS.includes(key as (typeof READ_OPERATIONS)[number])
          )
            return typeof value === "function" ? value.bind(reads) : value;
          return (...args: unknown[]): unknown => {
            log.push(String(key));
            return Reflect.apply(value, reads, args);
          };
        },
      },
    );
    const requests: ExcerptRequest[] = [];
    const vault = MemoryVault.with({
      cachedRead: async () => {
        log.push("vault");
        return "";
      },
    });
    const previousNote = vault.add("Note.md");
    const preparation = yield* preparationOver(vault, {
      operation: () => ({
        resolve: async (request: ExcerptRequest) => {
          requests.push(request);
          return { kind: "unavailable" as const };
        },
        [Symbol.asyncDispose]: async () => {},
      }),
    });
    const prepared = yield* preparation.forNote({
      reads: logged,
      notePath: "Note.md",
      settings: defaults,
      previousNote,
    });
    prepared.annotationImageLink(annotation)!();

    yield* prepared.prepare;

    expect(log.at(-1)).toBe("vault");
    expect(log.slice(0, -1).toSorted()).toEqual([...READ_OPERATIONS]);
    expect(requests).toMatchObject([
      {
        attachmentKey: "RGRPDF24",
        libraryID: 1,
        pdfPath: "/zotero/storage/RGRPDF24/paper.pdf",
        source: {
          kind: "zotero-db",
          database: {
            userID: 42,
            localUserKey: "LOCALKEY",
            serverID: "SERVER000001",
          },
          libraryID: 1,
          libraryRevision: 12,
        },
      },
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "fails with the vault's typed error when the previous note cannot be read",
  () =>
    Effect.gen(function* () {
      const { reads, annotation } = yield* seeded;
      const vault = MemoryVault.with({
        cachedRead: async () => {
          throw new Error("note unreadable");
        },
      });
      const previousNote = vault.add("Note.md");
      const preparation = yield* preparationOver(vault, {
        operation: () => ({
          resolve: async () => ({ kind: "unavailable" as const }),
          [Symbol.asyncDispose]: async () => {},
        }),
      });
      const prepared = yield* preparation.forNote({
        reads,
        notePath: "Note.md",
        settings: defaults,
        previousNote,
      });
      prepared.annotationImageLink(annotation)!();

      const error = yield* Effect.flip(prepared.prepare);

      expect(error).toMatchObject({
        _tag: "VaultError",
        operation: "cachedRead",
        path: "Note.md",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "aborts the resolution in progress when the note write is interrupted",
  () =>
    Effect.gen(function* () {
      const { reads, annotation } = yield* seeded;
      const pending = pendingResolve();
      const preparation = yield* preparationOver(new MemoryVault(), {
        operation: () => ({
          resolve: pending.resolve,
          [Symbol.asyncDispose]: async () => {},
        }),
      });
      const prepared = yield* preparation.forNote({
        reads,
        notePath: "Note.md",
        settings: defaults,
      });
      prepared.annotationImageLink(annotation)!();
      const write = yield* prepared.prepare.pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const signal = yield* Effect.promise(() => pending.started);

      yield* Fiber.interrupt(write);

      expect(signal?.aborted).toBe(true);
    }).pipe(Effect.scoped),
);

const CARD: CardExcerptOptions["annotation"] = {
  key: "FDRFQ7C2",
  parentKey: "RGRPDF24",
  type: "image",
  color: null,
  text: null,
  comment: null,
  pageLabel: "1",
  sortIndex: "00000|000000|00000",
  tags: [],
  version: 1,
  lock: null,
  position: { kind: "pdf-rects", pageIndex: 0, rects: [[0, 0, 10, 10]] },
};
const CARD_INSERT: CardExcerptOptions = {
  annotation: CARD,
  request: {
    annotation: CARD,
    source: {
      kind: "zotero-db",
      database: { userID: 1, localUserKey: "LOCAL", serverID: "S" },
      libraryID: 1,
      libraryRevision: 1,
    },
    sourceScope: "/zotero",
    attachmentKey: "RGRPDF24",
    libraryID: 1,
    pdfPath: PDF,
    syncedPdfMd5: null,
    zoteroPngPath: "/zotero/cache/library/FDRFQ7C2.png",
  },
  settings: defaults,
  notePath: "Note.md",
  syncedPdfMd5: null,
  record: UNRECORDED_ZOTERO_FILE,
  valid: Effect.succeed(true),
};

it.effect(
  "aborts the resolution in progress when the card insert is interrupted",
  () =>
    Effect.gen(function* () {
      const pending = pendingResolve();
      const preparation = yield* preparationOver(new MemoryVault(), {
        resolve: pending.resolve,
      });
      const prepared = yield* preparation.forCard(CARD_INSERT);
      prepared.helper!();
      const insert = yield* prepared.prepare.pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const signal = yield* Effect.promise(() => pending.started);

      yield* Fiber.interrupt(insert);

      expect(signal?.aborted).toBe(true);
    }).pipe(Effect.scoped),
);

it.effect(
  "asks for a drawn image of the card, and not for the one that Zotero has in its cache",
  () =>
    Effect.gen(function* () {
      const asked: (string | null)[] = [];
      const preparation = yield* preparationOver(new MemoryVault(), {
        resolve: async (request: ExcerptRequest) => {
          asked.push(request.zoteroPngPath);
          return { kind: "unavailable" as const };
        },
      });
      const prepared = yield* preparation.forCard(CARD_INSERT);
      prepared.helper!();
      yield* prepared.prepare;

      expect(asked).toEqual([null]);
    }).pipe(Effect.scoped),
);

it.effect(
  "ends the note write with a defect when the excerpt teardown rejects",
  () =>
    Effect.gen(function* () {
      const { reads, annotation } = yield* seeded;
      const teardown = new Error("renderer release failed");
      const preparation = yield* preparationOver(new MemoryVault(), {
        operation: () => ({
          resolve: async () => ({ kind: "unavailable" as const }),
          [Symbol.asyncDispose]: async () => {
            throw teardown;
          },
        }),
      });
      const prepared = yield* preparation.forNote({
        reads,
        notePath: "Note.md",
        settings: defaults,
      });
      prepared.annotationImageLink(annotation)!();

      const exit = yield* Effect.exit(prepared.prepare);

      expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(teardown);
    }).pipe(Effect.scoped),
);

const vaultOnDisk = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const parent = join(
        await getWorkspaceRoot(import.meta.dirname),
        ".scratch/excerpt-tests",
      );
      await mkdir(parent, { recursive: true });
      return await mkdtemp(`${parent}/note-`);
    }),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const vault = new MemoryVault();
  Object.assign(vault, {
    adapter: Object.assign(new FileSystemAdapter(), {
      getBasePath: () => root,
      getFullPath: (path: string) => `${root}/${path}`,
      reconcileInternalFile: async (path: string) => {
        await readFile(`${root}/${path}`);
        vault.add(path);
      },
    }),
  });
  return { root, vault };
});

const updateNote = Effect.fnUntraced(function* (options: {
  vault: MemoryVault;
  text: string;
  computer?: Partial<Computer>;
  settings?: typeof defaults;
  seed?: string;
  drawn?: { count: number };
  bytes?: Uint8Array;
  outcome?: ExcerptOutcome;
  images?: Images;
  preview?: boolean;
}) {
  const { vault, text, settings = defaults, preview, drawn } = options;
  const computer = { ...COMPUTER, ...options.computer };
  const previousNote = vault.add("Note.md", text);
  const { reads, annotations } = yield* computer.source === "file"
    ? seededFrom(options.seed ?? SEED, 1)
    : seededReplica;
  const preparation = yield* preparationOver(
    vault,
    options.images ?? {
      operation: () => ({
        resolve: async () => {
          if (drawn) drawn.count++;
          return (
            options.outcome ??
            availableOutcome({
              bytes: options.bytes ?? redPng,
              format: PNG_FORMAT,
              provenance: "rendered",
              freshness: "checked",
            })
          );
        },
        [Symbol.asyncDispose]: async () => {},
      }),
    },
    computer,
  );
  const prepared = yield* preparation.forNote({
    reads,
    notePath: "Note.md",
    settings,
    preview,
    previousNote,
  });
  const updated = yield* renderUntilNoDrafts(
    prepared,
    Effect.sync(() =>
      annotations
        .map((annotation) => `!${prepared.annotationImageLink(annotation)!()}`)
        .join("\n"),
    ),
  );
  if (!preview) yield* prepared.replaceOldImages;
  return {
    text: updated,
    refusals: prepared.refusals(),
    planned: prepared.plannedImages(),
    fileName: prepared.fileNameAfterDownload("RGRPDF24"),
  };
});

it.effect(
  "gives a picture the same name on two computers that draw other bytes",
  () =>
    Effect.gen(function* () {
      const names: string[][] = [];
      for (const bytes of [redPng, bluePng]) {
        const { vault } = yield* vaultOnDisk;
        yield* updateNote({ vault, text: "", bytes });
        names.push(pictures(vault));
      }

      expect(names[0]).toHaveLength(1);
      expect(names[1]).toEqual(names[0]);
    }).pipe(Effect.scoped),
);

it.effect(
  "uses the picture that the vault has and draws nothing, whatever its bytes",
  () =>
    Effect.gen(function* () {
      const { root, vault } = yield* vaultOnDisk;
      const drawn = { count: 0 };
      const made = yield* updateNote({
        vault,
        text: "",
        drawn,
      });
      const [picture] = pictures(vault);
      yield* Effect.promise(() => writeFile(join(root, picture!), bluePng));

      const updated = yield* updateNote({
        vault,
        text: made.text,
        drawn,
      });

      expect(drawn.count).toBe(1);
      expect(updated).toEqual(made);
      expect(pictures(vault)).toEqual([picture]);
      const kept = yield* Effect.promise(() => readFile(join(root, picture!)));
      expect(kept).toEqual(Buffer.from(bluePng));
    }).pipe(Effect.scoped),
);

it.effect.each([
  {
    change: "Zotero has another version of the PDF",
    seed: syncedSeed("fedcba9876543210fedcba9876543210"),
  },
  {
    change: "the annotation has another area",
    seed: syncedSeed(PDF_MD5).replace("[[0,0,10,10]]", "[[0,0,10,20]]"),
  },
])("draws a picture with a new name when $change", ({ seed }) =>
  Effect.gen(function* () {
    const { vault } = yield* vaultOnDisk;
    const drawn = { count: 0 };
    const { text } = yield* updateNote({
      vault,
      text: "",
      seed: syncedSeed(PDF_MD5),
      drawn,
    });
    const [before] = pictures(vault);

    const updated = yield* updateNote({
      vault,
      text,
      seed,
      drawn,
    });

    expect(drawn.count).toBe(2);
    expect(updated.text).not.toContain(before);
    expect(pictures(vault)).toHaveLength(2);
  }).pipe(Effect.scoped),
);

const pictureOfZotLit22 = Effect.fnUntraced(function* (
  { root, vault }: { root: string; vault: MemoryVault },
  folder: string,
) {
  const name = imageNameOfZotLit22({
    dataDir: "/zotero",
    attachmentKey: "RGRPDF24",
    annotationKey: "FDRFQ7C2",
  });
  const path = `${folder}${name}`;
  yield* Effect.promise(async () => {
    await mkdir(join(root, folder), { recursive: true });
    await writeFile(join(root, path), redPng);
  });
  vault.add(path);
  return path;
});

const pictures = (vault: MemoryVault) =>
  [...vault.files.keys()].filter((path) => path.includes("zotlit-excerpt-"));

it.effect(
  "puts the new picture in the place of the one that ZotLit 2.2 made, also in the other notes",
  () =>
    Effect.gen(function* () {
      const disk = yield* vaultOnDisk;
      const { vault } = disk;
      const old = yield* pictureOfZotLit22(disk, "");
      vault.add("Other.md", `![[${old}|300]]\n`);

      yield* updateNote({ vault, text: `![[${old}]]` });

      const [picture, ...copies] = pictures(vault);
      expect(copies).toEqual([]);
      expect(picture).not.toBe(old);
      expect(vault.contents.get("Other.md")).toBe(`![[${picture}|300]]\n`);
    }).pipe(Effect.scoped),
);

it.effect(
  "leaves a picture of ZotLit 2.2 that is in another folder than the new one",
  () =>
    Effect.gen(function* () {
      const disk = yield* vaultOnDisk;
      const { vault } = disk;
      const old = yield* pictureOfZotLit22(disk, "Old/");
      vault.add("Other.md", `![[${old}]]\n`);

      yield* updateNote({ vault, text: `![[${old}]]` });

      expect(pictures(vault)).toContain(old);
      expect(vault.contents.get("Other.md")).toBe(`![[${old}]]\n`);
    }).pipe(Effect.scoped),
);

it.effect(
  "links a new picture by its name alone when Obsidian makes the shortest links",
  () =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      vault.attachmentFolderPath = "assets";
      vault.newLinkFormat = "shortest";

      const { text } = yield* updateNote({ vault, text: "" });

      const [picture] = pictures(vault);
      expect(picture).toMatch(/^assets\//);
      expect(text).toBe(`![[${basename(picture!)}]]`);
    }).pipe(Effect.scoped),
);

const DEVICE_OF = { file: COMPUTER, "web-api": PHONE };

it.effect.each<LibrarySourceKind>(["file", "web-api"])(
  "keeps the link by name that the note has for its picture when the library of kind %s updates the note",
  (kind) =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      vault.attachmentFolderPath = "assets";
      yield* updateNote({ vault, text: "" });
      const [picture] = pictures(vault);
      const text = `![[${basename(picture!)}]]`;
      expect(text).not.toContain(picture);

      const updated = yield* updateNote({
        vault,
        text,
        computer: DEVICE_OF[kind],
      });

      expect(updated.text).toBe(text);
    }).pipe(Effect.scoped),
);

it.effect.each<LibrarySourceKind>(["file", "web-api"])(
  "uses the picture that the note links to outside the attachment folder when the library of kind %s updates the note",
  (kind) =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      vault.attachmentFolderPath = "assets";
      const drawn = { count: 0 };
      const made = yield* updateNote({ vault, text: "", drawn });
      const before = pictures(vault);
      vault.attachmentFolderPath = "elsewhere";

      const updated = yield* updateNote({
        vault,
        text: made.text,
        computer: DEVICE_OF[kind],
        drawn,
      });

      expect(updated).toEqual(made);
      expect(drawn.count).toBe(1);
      expect(pictures(vault)).toEqual(before);
    }).pipe(Effect.scoped),
);

const refusedFor = (reason: ZoteroFileProblem["reason"]) => [
  {
    subject: { kind: "annotation", key: "FDRFQ7C2", pageLabel: "1" },
    problem: { reason },
  },
];

it.effect(
  "identifies an unchecked picture without drawing it or creating a folder",
  () =>
    Effect.gen(function* () {
      const { root, vault } = yield* vaultOnDisk;
      vault.attachmentFolderPath = "new/images";
      const drawn = { count: 0 };
      const note = {
        vault,
        text: "",
        drawn,
        outcome: { kind: "unavailable" },
      } as const;

      const preview = yield* updateNote({ ...note, preview: true });
      expect(drawn.count).toBe(0);
      const files = yield* Effect.promise(() => readdir(root));
      expect(files).toEqual([]);
      expect(preview.refusals).toEqual([]);
      expect(preview.planned).toEqual([
        { kind: "annotation", key: "FDRFQ7C2", pageLabel: "1" },
      ]);
      const written = yield* updateNote(note);
      expect(written.refusals).toEqual(refusedFor("not-drawn"));
      expect(drawn.count).toBe(1);
    }).pipe(Effect.scoped),
);

it.effect("refuses a new picture below a file in both preview and update", () =>
  Effect.gen(function* () {
    const { root, vault } = yield* vaultOnDisk;
    yield* Effect.promise(() => writeFile(join(root, "paper.pdf"), "occupied"));
    vault.attachmentFolderPath = "paper.pdf/images";
    const note = { vault, text: "" };

    const preview = yield* updateNote({ ...note, preview: true });
    const written = yield* updateNote(note);

    expect(written.refusals).toEqual(refusedFor("not-saved"));
    expect(preview.refusals).toEqual(written.refusals);
  }).pipe(Effect.scoped),
);

it.effect.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "refuses a folder that cannot be created below a read-only folder",
  () =>
    Effect.gen(function* () {
      const { root, vault } = yield* vaultOnDisk;
      const locked = join(root, "locked");
      yield* Effect.acquireRelease(
        Effect.promise(() => mkdir(locked, { mode: 0o555 })),
        () => Effect.promise(() => chmod(locked, 0o755)),
      );
      vault.attachmentFolderPath = "locked/images";
      const note = { vault, text: "" };

      const preview = yield* updateNote({ ...note, preview: true });
      const written = yield* updateNote(note);
      expect(written.refusals).toEqual(refusedFor("not-saved"));
      expect(preview.refusals).toEqual(written.refusals);
    }).pipe(Effect.scoped),
);

const TO_DOWNLOAD = "update itemAttachments set syncState = 1;";
const SECOND_PDF = `
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
    (4, 2, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'SECND234'),
    (5, 4, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'FDRFQ7C3');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path, syncState)
    values (4, 1, 0, 'application/pdf', 'storage:second.pdf', 2);
  insert into itemAnnotations (itemID, parentItemID, type, color, pageLabel, position)
    values (5, 4, 3, '#ffd400', '2', '{"pageIndex":1,"rects":[[0,0,10,10]]}');
`;

it.effect.each<{
  state: string;
  reason: ZoteroFileProblem["reason"];
  seed?: string;
  zoteroFiles?: string[];
  outcome?: ExcerptOutcome;
}>([
  {
    state: "Zotero did not download the PDF",
    reason: "not-downloaded",
    seed: SEED + TO_DOWNLOAD,
    zoteroFiles: [],
  },
  { state: "the PDF is gone", reason: "missing", zoteroFiles: [] },
  {
    state: "Zotero has a newer PDF to download",
    reason: "outdated",
    seed: SEED + TO_DOWNLOAD,
  },
  {
    state: "ZotLit Reader is not installed",
    reason: "reader-unavailable",
    outcome: { kind: "unavailable", reader: { status: "absent" } },
  },
  {
    state: "ZotLit Reader cannot draw the page",
    reason: "not-drawn",
    outcome: { kind: "unavailable" },
  },
])(
  "refuses a new picture when $state, also while Zotero has its own",
  ({ reason, zoteroFiles = [PDF], ...options }) =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;

      const { refusals } = yield* updateNote({
        vault,
        text: "",
        computer: { zoteroFiles: [...zoteroFiles, ZOTERO_IMAGE] },
        ...options,
      });

      expect(refusals).toEqual(refusedFor(reason));
      expect(pictures(vault)).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses the picture of the vault while Zotero has a newer PDF to download",
  () =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      const { text } = yield* updateNote({ vault, text: "" });

      const { refusals } = yield* updateNote({
        vault,
        text,
        seed: SEED + TO_DOWNLOAD,
      });

      expect(refusals).toEqual(refusedFor("outdated"));
    }).pipe(Effect.scoped),
);

it.effect(
  "ends the write when the user cancels a download, and draws no picture of another PDF",
  () =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      const drawn = { count: 0 };
      const error = yield* Effect.flip(
        updateNote({
          vault,
          text: "",
          drawn,
          seed: SEED + TO_DOWNLOAD + SECOND_PDF,
          computer: {
            zoteroFiles: ["/zotero/storage/SECND234/second.pdf"],
            downloadAnswer: () => "cancelled",
          },
        }),
      );

      expect(error._tag).toBe("ZoteroDownloadCancelled");
      expect(drawn.count).toBe(0);
      expect(pictures(vault)).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  { version: "the newest", pictureOf: PDF_MD5, refusals: [] },
  {
    version: "an older",
    pictureOf: "1".repeat(32),
    refusals: refusedFor("missing"),
  },
])(
  "checks the picture of $version PDF against the server while the PDF is not here",
  ({ pictureOf, refusals: expected }) =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      const { text } = yield* updateNote({
        vault,
        text: "",
        seed: syncedSeed(pictureOf),
      });

      const { refusals } = yield* updateNote({
        vault,
        text,
        seed: syncedSeed("1".repeat(32)) + SERVER_HAS_PDF,
        computer: { zoteroFiles: [] },
      });

      expect(refusals).toEqual(expected);
    }).pipe(Effect.scoped),
);

it.effect.each([
  { state: "has no PDF yet", zoteroFiles: [] },
  { state: "has an older PDF", zoteroFiles: [PDF] },
])(
  "waits for the download and then makes the picture when Zotero $state",
  ({ zoteroFiles }) =>
    Effect.gen(function* () {
      const files: string[] = [...zoteroFiles];
      const { vault } = yield* vaultOnDisk;
      const { refusals, fileName } = yield* updateNote({
        vault,
        text: "",
        seed: SEED + TO_DOWNLOAD,
        computer: {
          zoteroFiles: files,
          downloadAnswer: (key) => {
            expect(key).toBe("RGRPDF24");
            files.push(SHORTENED_PDF);
            return DOWNLOADED;
          },
        },
      });

      expect(refusals).toEqual([]);
      expect(fileName).toBe("pap.pdf");
      const { vault: synced } = yield* vaultOnDisk;
      yield* updateNote({ vault: synced, text: "", seed: syncedSeed(PDF_MD5) });
      expect(pictures(vault)).toEqual(pictures(synced));
    }).pipe(Effect.scoped),
);

it.effect("downloads nothing for a preview", () =>
  Effect.gen(function* () {
    const { vault } = yield* vaultOnDisk;
    const { refusals } = yield* updateNote({
      vault,
      text: "",
      preview: true,
      seed: SEED + TO_DOWNLOAD,
      computer: {
        zoteroFiles: [],
        downloadAnswer: () =>
          expect.unreachable("a preview waits for no download"),
      },
    });
    expect(refusals).toEqual(refusedFor("not-downloaded"));
  }).pipe(Effect.scoped),
);

it.effect(
  "downloads the PDF of a card only when the text prints its image",
  () =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      const zoteroFiles: string[] = [];
      const requests: ExcerptRequest[] = [];
      const preparation = yield* preparationOver(
        vault,
        {
          resolve: async (request: ExcerptRequest) => {
            requests.push(request);
            return availableOutcome({
              bytes: redPng,
              format: PNG_FORMAT,
              provenance: "rendered",
              freshness: "checked",
            });
          },
        },
        {
          ...COMPUTER,
          zoteroFiles,
          downloadAnswer: () => {
            zoteroFiles.push(SHORTENED_PDF);
            return DOWNLOADED;
          },
        },
      );
      const card = yield* preparation.forCard({
        ...CARD_INSERT,
        record: {
          ...UNRECORDED_ZOTERO_FILE,
          whenAbsent: "not-downloaded",
          downloadPending: true,
        },
      });
      const text = yield* renderUntilNoDrafts(card, Effect.succeed("no image"));
      expect(text).toBe("no image");
      expect(zoteroFiles).toEqual([]);

      yield* renderUntilNoDrafts(
        card,
        Effect.sync(() => card.helper!()),
      );
      expect(card.refusals()).toEqual([]);
      expect(pictures(vault)).toHaveLength(1);
      expect(card.fileNameAfterDownload("RGRPDF24")).toBe("pap.pdf");
      expect(requests).toMatchObject([
        { syncedPdfMd5: PDF_MD5, pdfPath: SHORTENED_PDF },
      ]);
    }).pipe(Effect.scoped),
);

const LINK = { ...defaults, "attachment.zotero-images": "link" } as const;

it.effect(
  "links the image of a card only when Zotero has saved it, and else names the annotation",
  () =>
    Effect.gen(function* () {
      const insert = Effect.fnUntraced(function* (computer: Computer) {
        const preparation = yield* preparationOver(
          new MemoryVault(),
          {},
          computer,
        );
        const card = yield* preparation.forCard({
          ...CARD_INSERT,
          settings: LINK,
        });
        card.helper!();
        yield* card.prepare;
        return { text: card.helper!(), refusals: card.refusals() };
      });

      const linked = yield* insert({
        ...COMPUTER,
        zoteroFiles: [PDF, ZOTERO_IMAGE],
      });
      expect(linked).toEqual({
        text: `[FDRFQ7C2.png](file://${ZOTERO_IMAGE})`,
        refusals: [],
      });
      const refused = yield* insert(COMPUTER);
      expect(refused.refusals).toEqual(refusedFor("no-zotero-image"));
    }).pipe(Effect.scoped),
);

const neverDrawn = () => Promise.reject(new Error("ZotLit Reader is off"));
const PDF_STAMP = { size: 1, mtimeMs: 1 };

it.effect.each([
  { cache: "does not have", cached: undefined, refusals: 1 },
  {
    cache: "has",
    cached: { bytes: redPng, format: PNG_FORMAT, pdf: PDF_STAMP },
    refusals: 0,
  },
])(
  "previews the refusals of the write while ZotLit Reader is off and the cache $cache the image",
  ({ cached, refusals }) =>
    Effect.gen(function* () {
      const reader = switchableReader(
        fakeReaderApi(fakePdfEngine(neverDrawn)),
      ).layer;
      const images = yield* Effect.acquireDisposable(
        Effect.sync(
          () =>
            new ExcerptImageFixture(
              {
                render: neverDrawn,
                stamp: async () => PDF_STAMP,
                cache: { get: async () => cached, put: () => Effect.void },
              },
              undefined,
              reader,
            ),
        ),
      );
      const { vault } = yield* vaultOnDisk;
      const note = { vault, text: "", images, computer: { reader } };

      const preview = yield* updateNote({ ...note, preview: true });

      expect(preview.refusals).toEqual(
        refusedFor("reader-unavailable").slice(0, refusals),
      );
      const written = yield* updateNote(note);
      expect(written.refusals).toEqual(preview.refusals);
      if (cached) {
        expect(preview.planned).toHaveLength(1);
        expect(preview.text).toBe(written.text);
        const reused = yield* updateNote({
          ...note,
          text: written.text,
          preview: true,
        });
        expect(reused.planned).toEqual([]);
      }
    }).pipe(Effect.scoped),
);
