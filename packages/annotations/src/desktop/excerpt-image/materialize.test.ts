import type { ExcerptImage } from "#core/excerpt-image/format.ts";
import type { MaterializedExcerpt } from "#obsidian/excerpt-image/note-excerpts.ts";
import type {
  ExcerptOutcome,
  ExcerptRequest,
} from "#obsidian/excerpt-image/service.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { FileSystemAdapter } from "obsidian";
import { assert, expect, vi } from "vitest";

import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import { layerFileManagerFrom } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type {
  FileManager,
  FileManagerSource,
} from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import type { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { layerVaultDiskOver } from "@zotlit/plugin-shell/desktop/__fixtures__/vault-disk.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import {
  excerptAssetIdentities,
  makePublicationGate,
  materializeExcerpt,
} from "./materialize.ts";

import { availableOutcome } from "#__fixtures__/excerpt-image/outcome.ts";
import { redPng as png, bluePng } from "#__fixtures__/excerpt-image/png.ts";
import {
  chromiumLosslessWebp,
  sizedWebp,
} from "#__fixtures__/excerpt-image/webp.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { PNG_FORMAT, WEBP_FORMAT } from "#core/excerpt-image/format.ts";
import { usableExcerptWebp } from "#core/excerpt-image/webp.ts";
import {
  excerptAssetIdentityOf,
  isOwnedExcerptAssetPath,
} from "#obsidian/excerpt-image/contract.ts";

const pngImage: ExcerptImage = { bytes: png, format: PNG_FORMAT };
const otherImage: ExcerptImage = { bytes: bluePng, format: PNG_FORMAT };

const request: ExcerptRequest = {
  annotation: {
    key: "ANNOT001",
    parentKey: "ATTACH01",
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
  },
  source: {
    kind: "zotero-db",
    database: { userID: 1, localUserKey: "LOCAL", serverID: "SERVER" },
    libraryID: 1,
    libraryRevision: 1,
  },
  sourceScope: "/zotero",
  attachmentKey: "ATTACH01",
  libraryID: 1,
  pdfPath: "/paper.pdf",
  syncedPdfMd5: null,
  zoteroPngPath: null,
};

const stubWebpDecoder = (host: "decodes" | "fails" | "none") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      vi.stubGlobal(
        "createImageBitmap",
        host === "none"
          ? undefined
          : async () => {
              if (host === "fails") throw new Error("WebP decode failed");
              return { close: () => undefined };
            },
      );
    }),
    () => Effect.sync(() => vi.unstubAllGlobals()),
  );

const read = <A>(evaluate: () => Promise<A>) =>
  Effect.promise(() => evaluate());

type Services = FileManager | FileSystem.FileSystem | Vault | VaultDisk;

const decoratedFileSystem = (
  decorate: (fs: FileSystem.FileSystem) => Partial<FileSystem.FileSystem>,
) =>
  Layer.effect(
    FileSystem.FileSystem,
    Effect.map(FileSystem.FileSystem, (fs) =>
      FileSystem.FileSystem.of({ ...fs, ...decorate(fs) }),
    ),
  ).pipe(Layer.provide(NodeFileSystem.layer));

const fixtureOver = (
  fileSystem: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
) =>
  Effect.gen(function* () {
    const workspaceRoot = yield* read(() =>
      getWorkspaceRoot(import.meta.dirname),
    );
    const parent = join(workspaceRoot, ".scratch/excerpt-tests");
    yield* read(() => mkdir(parent, { recursive: true }));
    const root = yield* read(() => mkdtemp(`${parent}/vault-`));
    yield* Effect.addFinalizer(() =>
      read(() => rm(root, { recursive: true, force: true })),
    );
    const source = new MemoryVault();
    const reconcileInternalFile = vi.fn(async (path: string) => {
      await readFile(`${root}/${path}`);
      source.add(path);
    });
    Object.assign(source, {
      adapter: Object.assign(new FileSystemAdapter(), {
        getBasePath: () => root,
        getFullPath: (path: string) => `${root}/${path}`,
        reconcileInternalFile,
      }),
    });
    const createFolder = vi.spyOn(source, "createFolder");
    const vault = layerVaultFrom(source);
    const context = yield* Layer.build(
      Layer.mergeAll(
        vault,
        layerFileManagerFrom(
          stubService<FileManagerSource>("FileManagerSource", {}),
        ).pipe(Layer.provide(vault)),
        fileSystem,
        layerVaultDiskOver(source),
      ),
    );
    const gate = yield* makePublicationGate;
    const provide = <A, E>(effect: Effect.Effect<A, E, Services>) =>
      Effect.provideContext(effect, context);
    const settings = {
      ...defaults,
      "attachment.folder-path": "Images",
    };
    const publish = (
      outcome: ExcerptOutcome,
      options: {
        input?: ExcerptRequest;
        valid?: Effect.Effect<boolean>;
      } = {},
    ) =>
      provide(
        materializeExcerpt({
          gate,
          notePath: "Paper.md",
          settings,
          request: options.input ?? request,
          resolve: Effect.succeed(outcome),
          valid: options.valid,
        }),
      );
    return {
      root,
      source,
      createFolder,
      reconcileInternalFile,
      settings,
      publish,
      save: (input = request, image = pngImage) =>
        publish(
          availableOutcome({
            ...image,
            provenance: "rendered",
            freshness: "checked",
          }),
          { input },
        ),
    };
  });

const fixture = fixtureOver();

const savedPath = (result: MaterializedExcerpt) => {
  if (result.kind !== "saved" && result.kind !== "reused")
    throw new Error("Fixture image was not saved");
  return result.path;
};

it.effect(
  "waits for vault registration after complete bytes are published",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      f.reconcileInternalFile.mockImplementationOnce(async (path: string) => {
        expect(await readFile(join(f.root, path))).toEqual(png);
        expect(f.source.getFileByPath(path)).toBeNull();
        started.resolve();
        await release.promise;
        f.source.add(path);
      });
      const operation = yield* f
        .save()
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* read(() => started.promise);
      expect(operation.pollUnsafe()).toBeUndefined();
      release.resolve();
      expect((yield* Fiber.join(operation)).kind).toBe("saved");
    }).pipe(Effect.scoped),
);

it.effect("leaves published bytes when vault registration fails", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    f.reconcileInternalFile.mockImplementation(async () => {});
    const saveResult = yield* f.save();
    expect(saveResult).toEqual({
      kind: "refused",
      problem: { reason: "not-saved" },
    });
    const [name] = yield* read(() => readdir(join(f.root, "Images")));
    const file = yield* read(() => readFile(join(f.root, "Images", name!)));
    expect(file).toEqual(png);
  }).pipe(Effect.scoped),
);

it.effect(
  "releases an interrupted owner before a concurrent consumer adopts the same asset",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      f.reconcileInternalFile.mockImplementationOnce(async () => {
        started.resolve();
        await release.promise;
      });
      const cancelled = yield* f
        .save()
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* read(() => started.promise);
      const consumer = yield* f
        .save()
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Fiber.interrupt(cancelled);
      release.resolve();
      const cancelledResult = yield* Fiber.await(cancelled);
      expect(Exit.hasInterrupts(cancelledResult)).toBe(true);
      const consumerResult = yield* Fiber.join(consumer);
      const path = savedPath(consumerResult);
      const file = yield* read(() => readFile(join(f.root, path)));
      expect(file).toEqual(png);
      const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
      expect(readdirResult).toHaveLength(1);
      expect(f.source.getFileByPath(path)).not.toBeNull();
    }).pipe(Effect.scoped),
);

it.effect(
  "takes back the bytes of a save interrupted while it links them",
  () =>
    Effect.gen(function* () {
      const linked = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const f = yield* fixtureOver(
        decoratedFileSystem((fs) => ({
          link: (from, to) =>
            fs.link(from, to).pipe(
              Effect.andThen(
                Effect.promise(() => {
                  linked.resolve();
                  return release.promise;
                }),
              ),
            ),
        })),
      );
      const save = yield* f
        .save()
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* read(() => linked.promise);
      const interrupting = yield* Fiber.interrupt(save).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      release.resolve();
      yield* Fiber.join(interrupting);
      const saveResult = yield* Fiber.await(save);
      expect(Exit.hasInterrupts(saveResult)).toBe(true);
      const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
      expect(readdirResult).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "takes back the bytes of a save whose cause holds an interrupt and a failure",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      let registered = false;
      f.reconcileInternalFile.mockImplementationOnce(async () => {
        registered = true;
      });
      const outcome = availableOutcome({
        ...pngImage,
        provenance: "rendered",
        freshness: "checked",
      });
      yield* Effect.exit(
        f.publish(outcome, {
          valid: Effect.suspend(() =>
            registered
              ? Effect.failCause(
                  Cause.combine(
                    Cause.interrupt(),
                    Cause.die(new Error("target check failed")),
                  ),
                )
              : Effect.succeed(true),
          ),
        }),
      );
      expect(registered).toBe(true);
      const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
      expect(readdirResult).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "publishes one complete file for concurrent drawings, the same for each source",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const results = yield* Effect.all(
        [
          f.save(),
          f.save(request, otherImage),
          f.save({ ...request, sourceScope: "/other-zotero" }),
        ],
        { concurrency: "unbounded" },
      );
      const [path, ...others] = new Set(results.map(savedPath));
      expect(others).toEqual([]);
      const readdirResult = yield* read(() => readdir(`${f.root}/Images`));
      expect(readdirResult).toEqual([path!.split("/").at(-1)]);
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(png);
    }).pipe(Effect.scoped),
);

it.effect(
  "names the image by the library, the attachment and the annotation, and gives the same keys in a group another image",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const inLibrary = (group: string): ExcerptRequest => ({
        ...request,
        attachmentKey: `RGRPDF24${group}`,
        annotation: { ...request.annotation, key: `FDRFQ7C2${group}` },
      });
      const identity = (named: string) =>
        createHash("sha256").update(named).digest("hex");

      const personal = yield* f.save(inLibrary(""));
      const group = yield* f.save(inLibrary("g77"));

      expect(excerptAssetIdentityOf(savedPath(personal))).toBe(
        identity('["zotero","user","RGRPDF24","FDRFQ7C2"]'),
      );
      expect(excerptAssetIdentityOf(savedPath(group))).toBe(
        identity('["zotero",77,"RGRPDF24g77","FDRFQ7C2g77"]'),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "takes the file that another device wrote and the vault does not list yet, without overwriting it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const firstSave = yield* f.save();
      const path = savedPath(firstSave);
      f.source.remove(path);
      yield* read(() => writeFile(`${f.root}/${path}`, bluePng));
      const secondSave = yield* f.save();
      expect(savedPath(secondSave)).toBe(path);
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(bluePng);
      const readdirResult = yield* read(() => readdir(`${f.root}/Images`));
      expect(readdirResult).toHaveLength(1);
    }).pipe(Effect.scoped),
);

it.effect(
  "leaves an asset it found at its destination when it is interrupted",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const firstSave = yield* f.save();
      const path = savedPath(firstSave);
      f.source.remove(path);
      const started = Promise.withResolvers<void>();
      f.reconcileInternalFile.mockImplementationOnce(async () => {
        started.resolve();
        await new Promise<never>(() => {});
      });
      const second = yield* f
        .save()
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* read(() => started.promise);
      yield* Fiber.interrupt(second);
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(png);
    }).pipe(Effect.scoped),
);

it.effect(
  "takes back the file it created when it is interrupted during vault registration",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const started = Promise.withResolvers<void>();
      f.reconcileInternalFile.mockImplementationOnce(async () => {
        started.resolve();
        await new Promise<never>(() => {});
      });
      const save = yield* f
        .save()
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* read(() => started.promise);
      yield* Fiber.interrupt(save);
      const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
      expect(readdirResult).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("returns a destination failure before any embed can be emitted", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* read(() => writeFile(`${f.root}/Images`, "occupied"));
    const saveResult = yield* f.save();
    expect(saveResult).toEqual({
      kind: "refused",
      problem: { reason: "not-saved" },
    });
    const file = yield* read(() => readFile(`${f.root}/Images`, "utf8"));
    expect(file).toBe("occupied");
  }).pipe(Effect.scoped),
);

it.effect(
  "publishes a lossless WebP asset under its own extension and retains it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      yield* stubWebpDecoder("decodes");
      const bytes = Buffer.from(chromiumLosslessWebp);
      const saved = yield* f.save(request, { bytes, format: WEBP_FORMAT });
      assert(saved.kind === "saved", "Fixture image was not saved");
      expect(saved.path.endsWith(".webp")).toBe(true);
      const file = yield* read(() => readFile(`${f.root}/${saved.path}`));
      expect(file).toEqual(bytes);
      const again = yield* f.save(request, { bytes, format: WEBP_FORMAT });
      expect(again).toEqual({ kind: "reused", path: saved.path });
      expect(f.source.getFileByPath(saved.path)).not.toBeNull();
    }).pipe(Effect.scoped),
);

it.effect("refuses bytes that disagree with their declared format", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const malformed: ExcerptImage[] = [
      { bytes: png, format: WEBP_FORMAT },
      { bytes: Buffer.from(chromiumLosslessWebp), format: PNG_FORMAT },
      {
        bytes: Buffer.from(chromiumLosslessWebp.subarray(0, 12)),
        format: WEBP_FORMAT,
      },
    ];
    for (const image of malformed) {
      const saveResult = yield* f.save(request, image);
      expect(saveResult).toEqual({
        kind: "refused",
        problem: { reason: "not-drawn" },
      });
    }
    const readdirResult = yield* read(() => readdir(f.root));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("refuses a WebP whose declared geometry is past the bounds", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const bytes = sizedWebp(16_383, 16_383);
    const saveResult = yield* f.save(request, { bytes, format: WEBP_FORMAT });
    expect(saveResult).toEqual({
      kind: "refused",
      problem: { reason: "not-drawn" },
    });
    const readdirResult = yield* read(() => readdir(f.root));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses a store WebP whose pixels the host's decoder cannot reconstruct",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const headerOnly = sizedWebp(8, 8);
      expect(usableExcerptWebp(headerOnly)).toBe(true);
      let annotations = 0;
      const publish = (bytes: Uint8Array, provenance: "cache" | "rendered") =>
        f.publish(
          availableOutcome({
            bytes,
            format: WEBP_FORMAT,
            provenance,
            freshness: "checked",
          }),
          {
            input: {
              ...request,
              annotation: { ...request.annotation, key: `ANN${annotations++}` },
            },
          },
        );
      yield* stubWebpDecoder("fails");
      const publishResult = yield* publish(headerOnly, "cache");
      expect(publishResult).toEqual({
        kind: "refused",
        problem: { reason: "not-drawn" },
      });
      const readdirResult = yield* read(() => readdir(f.root));
      expect(readdirResult).toEqual([]);
      expect((yield* publish(headerOnly, "rendered")).kind).toBe("saved");
      yield* stubWebpDecoder("decodes");
      expect((yield* publish(chromiumLosslessWebp, "cache")).kind).toBe(
        "saved",
      );
      yield* stubWebpDecoder("none");
      const noDecoderPublish = yield* publish(chromiumLosslessWebp, "cache");
      expect(noDecoderPublish).toEqual({
        kind: "refused",
        problem: { reason: "not-drawn" },
      });
    }).pipe(Effect.scoped),
);

it("owns published assets of either extension and nothing else", () => {
  const identities = excerptAssetIdentities(request);
  const identity = identities[0]!;
  const digest = "a".repeat(64);
  const name = (suffix: string) =>
    `Images/zotlit-excerpt-${identity}-${digest}.${suffix}`;
  expect(isOwnedExcerptAssetPath(name("webp"), identities)).toBe(true);
  expect(isOwnedExcerptAssetPath(name("png"), identities)).toBe(true);
  for (const foreign of [
    name("gif"),
    `Images/zotlit-excerpt-${identity}-${digest}.webp.png`,
    `Images/zotlit-excerpt-${identity}-${"a".repeat(63)}.webp`,
    `Images/zotlit-excerpt-${"b".repeat(64)}-${digest}.webp`,
  ])
    expect(isOwnedExcerptAssetPath(foreign, identities)).toBe(false);
});
