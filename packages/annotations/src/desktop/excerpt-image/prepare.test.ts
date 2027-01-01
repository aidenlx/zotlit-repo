import type { ExcerptImageFixture } from "#__fixtures__/excerpt-image/service.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Cause, Context, Effect, Exit, Fiber, Layer } from "effect";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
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
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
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
import { effectImageResolver } from "#__fixtures__/excerpt-image/service.ts";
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

const PDF_MD5 = "0123456789abcdef0123456789abcdef";

const syncedSeed = (md5: string) => `${SEED}
  update itemAttachments set storageHash = '${md5}', storageModTime = 1700000000000;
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
  "AttachmentsByKeys",
  "DatabaseIdentity",
  "Libraries",
] as const;

const settings = { ...defaults, "attachment.import": true };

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
  const [annotation] = getAnnotationsByKey(client, ["FDRFQ7C2"], libraryID);
  return { reads, annotation: annotation! };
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
  active: LibrarySourceKind = "file",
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
            NodeFileSystem.layer,
            Layer.succeed(
              LibrarySource,
              stubService<LibrarySource["Service"]>("LibrarySource", {
                active,
              }),
            ),
            Layer.mock(ZoteroPref, {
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
      settings,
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
        settings,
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
        settings,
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

it.effect(
  "aborts the resolution in progress when the card insert is interrupted",
  () =>
    Effect.gen(function* () {
      const pending = pendingResolve();
      const preparation = yield* preparationOver(new MemoryVault(), {
        resolve: pending.resolve,
      });
      const annotation: ExcerptRequest["annotation"] = {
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
      const card = yield* preparation.forCard({
        annotation,
        request: {
          annotation,
          source: {
            kind: "zotero-db",
            database: { userID: 1, localUserKey: "LOCAL", serverID: "S" },
            libraryID: 1,
            libraryRevision: 1,
          },
          sourceScope: "/zotero",
          attachmentKey: "RGRPDF24",
          libraryID: 1,
          pdfPath: "/zotero/storage/RGRPDF24/paper.pdf",
          syncedPdfMd5: null,
          zoteroPngPath: null,
        },
        settings,
        notePath: "Note.md",
        sourceLink: "[Zotero](zotero://open)",
        valid: Effect.succeed(true),
      });
      const insert = yield* card.prepare.pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const signal = yield* Effect.promise(() => pending.started);

      yield* Fiber.interrupt(insert);

      expect(signal?.aborted).toBe(true);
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
        settings,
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
  source: LibrarySourceKind;
  seed?: string;
  drawn?: { count: number };
  bytes?: Uint8Array;
}) {
  const { vault, text, source, drawn, bytes = redPng } = options;
  const previousNote = vault.add("Note.md", text);
  const { reads, annotation } = yield* source === "file"
    ? seededFrom(options.seed ?? SEED, 1)
    : seededReplica;
  const preparation = yield* preparationOver(
    vault,
    {
      operation: () => ({
        resolve: async () => {
          if (drawn) drawn.count++;
          return availableOutcome({
            bytes,
            format: PNG_FORMAT,
            provenance: "rendered",
            freshness: "checked",
          });
        },
        [Symbol.asyncDispose]: async () => {},
      }),
    },
    source,
  );
  const prepared = yield* preparation.forNote({
    reads,
    notePath: "Note.md",
    settings,
    previousNote,
  });
  const link = prepared.annotationImageLink(annotation)!;
  const updated = yield* renderUntilNoDrafts(
    prepared,
    Effect.sync(() => `!${link()}`),
  );
  return { text: updated, summary: prepared.summary() };
});

it.effect(
  "keeps the picture that Zotero on this computer made when the online library updates the note, and reports no image",
  () =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      const { text: made } = yield* updateNote({
        vault,
        text: "",
        source: "file",
      });
      expect(made).toContain("zotlit-excerpt-");

      const kept = yield* updateNote({ vault, text: made, source: "web-api" });

      expect(kept).toEqual({
        text: made,
        summary: { zotero: 0, unchecked: 0, unavailable: 0 },
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "gives a picture the same name on two computers that draw other bytes",
  () =>
    Effect.gen(function* () {
      const names: string[][] = [];
      for (const bytes of [redPng, bluePng]) {
        const { vault } = yield* vaultOnDisk;
        yield* updateNote({ vault, text: "", source: "file", bytes });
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
        source: "file",
        drawn,
      });
      const [picture] = pictures(vault);
      yield* Effect.promise(() => writeFile(join(root, picture!), bluePng));

      const updated = yield* updateNote({
        vault,
        text: made.text,
        source: "file",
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
      source: "file",
      seed: syncedSeed(PDF_MD5),
      drawn,
    });
    const [before] = pictures(vault);

    const updated = yield* updateNote({
      vault,
      text,
      source: "file",
      seed,
      drawn,
    });

    expect(drawn.count).toBe(2);
    expect(updated.text).not.toContain(before);
    expect(pictures(vault)).toHaveLength(2);
  }).pipe(Effect.scoped),
);

const ZOTLIT_2_2_IDENTITY = createHash("sha256")
  .update(
    JSON.stringify([
      "/zotero",
      ["zotero", "SERVER000001"],
      1,
      "RGRPDF24",
      "FDRFQ7C2",
    ]),
  )
  .digest("hex");

const pictureOfZotLit22 = Effect.fnUntraced(function* (
  { root, vault }: { root: string; vault: MemoryVault },
  folder: string,
) {
  const path = `${folder}zotlit-excerpt-${ZOTLIT_2_2_IDENTITY}-${"a".repeat(64)}.png`;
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

      yield* updateNote({ vault, text: `![[${old}]]`, source: "file" });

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

      yield* updateNote({ vault, text: `![[${old}]]`, source: "file" });

      expect(pictures(vault)).toContain(old);
      expect(vault.contents.get("Other.md")).toBe(`![[${old}]]\n`);
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps the picture that ZotLit 2.2 made beside the link to its annotation when the online library updates the note",
  () =>
    Effect.gen(function* () {
      const disk = yield* vaultOnDisk;
      const { vault } = disk;
      const path = yield* pictureOfZotLit22(disk, "");
      const text = `> [!note] Page [1](zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=1)\n>\n> ![[${path}]]\n`;

      const kept = yield* updateNote({ vault, text, source: "web-api" });

      expect(kept.text).toContain(path);
    }).pipe(Effect.scoped),
);

it.effect(
  "links a new picture by its name alone when Obsidian makes the shortest links",
  () =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      vault.attachmentFolderPath = "assets";
      vault.newLinkFormat = "shortest";

      const { text } = yield* updateNote({ vault, text: "", source: "file" });

      const [picture] = pictures(vault);
      expect(picture).toMatch(/^assets\//);
      expect(text).toBe(`![[${basename(picture!)}]]`);
    }).pipe(Effect.scoped),
);

it.effect.each<LibrarySourceKind>(["file", "web-api"])(
  "keeps the link by name that the note has for its picture when the library of kind %s updates the note",
  (source) =>
    Effect.gen(function* () {
      const { vault } = yield* vaultOnDisk;
      vault.attachmentFolderPath = "assets";
      yield* updateNote({ vault, text: "", source: "file" });
      const [picture] = pictures(vault);
      const text = `![[${basename(picture!)}]]`;
      expect(text).not.toContain(picture);

      const updated = yield* updateNote({ vault, text, source });

      expect(updated.text).toBe(text);
    }).pipe(Effect.scoped),
);
