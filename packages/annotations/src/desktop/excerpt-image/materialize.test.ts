import type { ExcerptImage } from "#core/excerpt-image/format.ts";
import type { MaterializedExcerpt } from "#obsidian/excerpt-image/note-excerpts.ts";
import type {
  ExcerptOutcome,
  ExcerptRequest,
} from "#obsidian/excerpt-image/service.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Cause, Context, Effect, Exit, Fiber, FileSystem, Layer } from "effect";
import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
  truncate,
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
import type { ConnectHandlers } from "@zotlit/reader-api";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

import {
  excerptAssetIdentities,
  makePublicationGate,
  materializeExcerpt,
  retainExcerpt,
} from "./materialize.ts";

import { availableOutcome } from "#__fixtures__/excerpt-image/outcome.ts";
import {
  redPng as png,
  bluePng,
  corruptPng,
} from "#__fixtures__/excerpt-image/png.ts";
import {
  chromiumLosslessWebp,
  sizedWebp,
} from "#__fixtures__/excerpt-image/webp.ts";
import { fakePdfEngine, fakeReaderApi } from "#__fixtures__/pdf-engine.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { PNG_FORMAT, WEBP_FORMAT } from "#core/excerpt-image/format.ts";
import { usableExcerptWebp } from "#core/excerpt-image/webp.ts";
import { layerExcerptImage } from "#desktop/excerpt-image/layer.ts";
import {
  excerptAssetIdentityOf,
  isOwnedExcerptAssetPath,
} from "#obsidian/excerpt-image/contract.ts";
import { NO_REFERENCED_EXCERPTS } from "#obsidian/excerpt-image/references.ts";
import { ExcerptImageService } from "#obsidian/excerpt-image/service.ts";
import { layerReaderConnection } from "#obsidian/reader-connection/service.ts";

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
      "attachment.import": true,
      "attachment.folder-path": "Images",
    };
    const publish = (
      outcome: ExcerptOutcome,
      options: {
        input?: ExcerptRequest;
        publishSettings?: typeof settings;
      } = {},
    ) =>
      provide(
        materializeExcerpt({
          gate,
          notePath: "Paper.md",
          settings: options.publishSettings ?? settings,
          request: options.input ?? request,
          outcome,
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
      retain: (input: ExcerptRequest, paths: readonly string[]) =>
        provide(
          retainExcerpt({
            annotationKey: input.annotation.key,
            identities: excerptAssetIdentities(input),
            zoteroPngPath: input.zoteroPngPath,
            previous: { ...NO_REFERENCED_EXCERPTS, paths },
          }),
        ),
    };
  });

const fixture = fixtureOver();

const savedPath = (result: MaterializedExcerpt) => {
  if (result.kind !== "saved") throw new Error("Fixture image was not saved");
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
    expect(saveResult).toEqual({ kind: "unavailable", reason: "write" });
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
      const f = yield* fixtureOver(
        decoratedFileSystem((fs) => ({
          readFile: (path) =>
            path.endsWith(".png")
              ? Effect.failCause(
                  Cause.combine(
                    Cause.interrupt(),
                    Cause.die(new Error("read failed")),
                  ),
                )
              : fs.readFile(path),
        })),
      );
      yield* Effect.exit(f.save());
      const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
      expect(readdirResult).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "publishes complete immutable versions, the same for each source",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const results = yield* Effect.all(
        [
          f.save(),
          f.save(),
          f.save(request, otherImage),
          f.save({ ...request, sourceScope: "/other-zotero" }),
        ],
        { concurrency: "unbounded" },
      );
      const paths = results.map(savedPath);
      expect(paths[0]).toBe(paths[1]);
      expect(paths[3]).toBe(paths[0]);
      expect(new Set(paths).size).toBe(2);
      const readdirResult = yield* read(() => readdir(`${f.root}/Images`));
      expect(readdirResult).toHaveLength(2);
      const file = yield* read(() => readFile(`${f.root}/${paths[0]}`));
      expect(file).toEqual(png);
      const otherImageFile = yield* read(() =>
        readFile(`${f.root}/${paths[2]}`),
      );
      expect(otherImageFile).toEqual(bluePng);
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

it.effect("refuses a corrupt occupied target without overwriting it", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const saveResult = yield* f.save();
    const path = savedPath(saveResult);
    yield* read(() => writeFile(`${f.root}/${path}`, "existing-owner"));
    const refusedSave = yield* f.save();
    expect(refusedSave).toEqual({ kind: "unavailable", reason: "write" });
    const file = yield* read(() => readFile(`${f.root}/${path}`, "utf8"));
    expect(file).toBe("existing-owner");
    const readdirResult = yield* read(() => readdir(`${f.root}/Images`));
    expect(readdirResult).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses an occupied target of the same length and other bytes without overwriting it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const firstSave = yield* f.save();
      const path = savedPath(firstSave);
      const other = Buffer.from(png);
      other.writeUInt8(
        other.readUInt8(other.length - 1) ^ 0xff,
        other.length - 1,
      );
      yield* read(() => writeFile(`${f.root}/${path}`, other));
      const refusedSave = yield* f.save();
      expect(refusedSave).toEqual({ kind: "unavailable", reason: "write" });
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(other);
    }).pipe(Effect.scoped),
);

it.effect(
  "leaves an asset it found at its destination when it is interrupted",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const firstSave = yield* f.save();
      const path = savedPath(firstSave);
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

it.effect("creates no folder or file with attachment import disabled", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    const result = yield* f.publish(
      availableOutcome({
        bytes: new Uint8Array([1]),
        format: PNG_FORMAT,
        provenance: "zotero",
        freshness: "uncertain",
      }),
      { publishSettings: { ...f.settings, "attachment.import": false } },
    );
    expect(result).toEqual({ kind: "unavailable", reason: "disabled" });
    expect(f.createFolder).not.toHaveBeenCalled();
    const readdirResult = yield* read(() => readdir(f.root));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("returns a destination failure before any embed can be emitted", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* read(() => writeFile(`${f.root}/Images`, "occupied"));
    const saveResult = yield* f.save();
    expect(saveResult).toEqual({ kind: "unavailable", reason: "write" });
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
      expect(saved.outcome.format).toBe(WEBP_FORMAT);
      const file = yield* read(() => readFile(`${f.root}/${saved.path}`));
      expect(file).toEqual(bytes);
      const retainResult = yield* f.retain(request, [saved.path]);
      expect(retainResult).toEqual({
        kind: "retained",
        path: saved.path,
      });
      expect(f.source.getFileByPath(saved.path)).not.toBeNull();
    }).pipe(Effect.scoped),
);

it.effect("keeps legacy PNG assets retainable beside a WebP asset", () =>
  Effect.gen(function* () {
    const f = yield* fixture;
    yield* stubWebpDecoder("decodes");
    const saveResult = yield* f.save(request, pngImage);
    const legacy = savedPath(saveResult);
    const webpSave = yield* f.save(request, {
      bytes: Buffer.from(chromiumLosslessWebp),
      format: WEBP_FORMAT,
    });
    const webp = savedPath(webpSave);
    const readdirResult = yield* read(() => readdir(`${f.root}/Images`));
    expect(readdirResult).toHaveLength(2);
    for (const path of [legacy, webp]) {
      const retainResult = yield* f.retain(request, [path]);
      expect(retainResult).toEqual({
        kind: "retained",
        path,
      });
    }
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
        kind: "unavailable",
        reason: "source",
      });
    }
    const readdirResult = yield* read(() => readdir(f.root));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses a WebP whose declared geometry is past the bounds, saved or retained",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const bytes = sizedWebp(16_383, 16_383);
      const saveResult = yield* f.save(request, { bytes, format: WEBP_FORMAT });
      expect(saveResult).toEqual({
        kind: "unavailable",
        reason: "source",
      });
      yield* read(() => mkdir(`${f.root}/Images`));
      const path = `Images/zotlit-excerpt-${excerptAssetIdentities(request)[0]}-${"a".repeat(64)}.webp`;
      yield* read(() => writeFile(`${f.root}/${path}`, bytes));
      const retainResult = yield* f.retain(request, [path]);
      expect(retainResult).toBeUndefined();
      const readdirResult = yield* read(() => readdir(f.root));
      expect(readdirResult).toEqual(["Images"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses a vault WebP whose pixels the host's decoder cannot reconstruct",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const [identity] = excerptAssetIdentities(request);
      const headerOnly = sizedWebp(8, 8);
      expect(usableExcerptWebp(headerOnly)).toBe(true);
      yield* read(() => mkdir(`${f.root}/Images`));
      const damaged = `Images/zotlit-excerpt-${identity}-${"a".repeat(64)}.webp`;
      yield* read(() => writeFile(`${f.root}/${damaged}`, headerOnly));
      yield* stubWebpDecoder("fails");
      const retainResult = yield* f.retain(request, [damaged]);
      expect(retainResult).toBeUndefined();
      const decodable = `Images/zotlit-excerpt-${identity}-${"b".repeat(64)}.webp`;
      yield* read(() =>
        writeFile(`${f.root}/${decodable}`, chromiumLosslessWebp),
      );
      yield* stubWebpDecoder("decodes");
      const decodableRetain = yield* f.retain(request, [decodable]);
      expect(decodableRetain).toEqual({
        kind: "retained",
        path: decodable,
      });
      const file = yield* read(() => readFile(`${f.root}/${decodable}`));
      expect(file).toEqual(Buffer.from(chromiumLosslessWebp));
    }).pipe(Effect.scoped),
);

it.effect(
  "refuses a store WebP whose pixels the host's decoder cannot reconstruct",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const headerOnly = sizedWebp(8, 8);
      expect(usableExcerptWebp(headerOnly)).toBe(true);
      const publish = (bytes: Uint8Array, provenance: "cache" | "rendered") =>
        f.publish(
          availableOutcome({
            bytes,
            format: WEBP_FORMAT,
            provenance,
            freshness: "checked",
          }),
        );
      yield* stubWebpDecoder("fails");
      const publishResult = yield* publish(headerOnly, "cache");
      expect(publishResult).toEqual({
        kind: "unavailable",
        reason: "source",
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
        kind: "unavailable",
        reason: "source",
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

it.effect(
  "keeps an asset the previous release named, and names a new one after the current identity",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const [current, , previous] = excerptAssetIdentities(request);
      const released = createHash("sha256")
        .update(
          JSON.stringify([
            "/zotero",
            ["zotero-db", 1, "LOCAL", "SERVER", 1],
            1,
            "ATTACH01",
            "ANNOT001",
          ]),
        )
        .digest("hex");
      expect(previous).toBe(released);
      expect(current).not.toBe(previous);
      yield* read(() => mkdir(`${f.root}/Images`));
      const path = `Images/zotlit-excerpt-${released}-${"a".repeat(64)}.png`;
      yield* read(() => writeFile(`${f.root}/${path}`, png));
      const retainResult = yield* f.retain(request, [path]);
      expect(retainResult).toEqual({
        kind: "retained",
        path,
      });
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(png);
      const saveResult = yield* f.save(request, pngImage);
      const saved = savedPath(saveResult);
      expect(saved).toContain(current);
      expect(saved).not.toContain(previous);
    }).pipe(Effect.scoped),
);

it.effect(
  "retains only a referenced version owned by the same Attachment and Annotation",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const saveResult = yield* f.save(request, pngImage);
      const path = savedPath(saveResult);
      const changed = {
        ...request,
        annotation: { ...request.annotation, color: "#ff0000", version: 2 },
      };
      const retainResult = yield* f.retain(changed, [path]);
      expect(retainResult).toEqual({
        kind: "retained",
        path,
      });
      for (const input of [
        { ...request, attachmentKey: "OTHERATT" },
        { ...request, annotation: { ...request.annotation, key: "OTHERANN" } },
      ]) {
        const foreignRetain = yield* f.retain(input, [path]);
        expect(foreignRetain).toBeUndefined();
      }
      const unreferencedRetain = yield* f.retain(request, []);
      expect(unreferencedRetain).toBeUndefined();
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(png);
      yield* read(() => writeFile(`${f.root}/${path}`, "corrupt"));
      const corruptRetain = yield* f.retain(request, [path]);
      expect(corruptRetain).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect(
  "requires the current source bytes to prove ownership of a referenced legacy image",
  () =>
    Effect.gen(function* () {
      const legacyRequest = {
        ...request,
        annotation: { ...request.annotation, key: "ANNT2345" },
      };
      const f = yield* fixture;
      yield* read(() => mkdir(`${f.root}/Images`));
      const path = "Images/ANNT2345.png";
      yield* read(() => writeFile(`${f.root}/${path}`, png));
      const source = `${f.root}/source.png`;
      yield* read(() => writeFile(source, png));
      const retainResult = yield* f.retain(legacyRequest, [path]);
      expect(retainResult).toBeUndefined();
      const provenRetain = yield* f.retain(
        { ...legacyRequest, zoteroPngPath: source },
        [path],
      );
      expect(provenRetain).toEqual({ kind: "retained", path });
      yield* read(() => writeFile(source, "different-library"));
      const changedSourceRetain = yield* f.retain(
        { ...legacyRequest, zoteroPngPath: source },
        [path],
      );
      expect(changedSourceRetain).toBeUndefined();
      const file = yield* read(() => readFile(`${f.root}/${path}`));
      expect(file).toEqual(png);
    }).pipe(Effect.scoped),
);

it.effect(
  "rejects an oversized referenced image before reading its contents",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const saveResult = yield* f.save(request, pngImage);
      const path = savedPath(saveResult);
      yield* read(() => truncate(`${f.root}/${path}`, 32 * 1024 * 1024 + 1));
      const retainResult = yield* f.retain(request, [path]);
      expect(retainResult).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect.each(["truncated", "idat", "scanline"] as const)(
  "rejects an unusable PNG (%s)",
  (kind) =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const saveResult = yield* f.save(request, {
        bytes: corruptPng(kind),
        format: PNG_FORMAT,
      });
      const path = savedPath(saveResult);
      const retainResult = yield* f.retain(request, [path]);
      expect(retainResult).toBeUndefined();
    }).pipe(Effect.scoped),
);

it.effect(
  "keeps a durable excerpt's file name across a ZotLit Reader update",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      let connect: ConnectHandlers | undefined;
      const context = yield* Layer.build(
        layerExcerptImage({
          render: async () => pngImage,
          stamp: async () => ({ size: 1, mtimeMs: 1 }),
        }).pipe(
          Layer.provide([
            NodeFileSystem.layer,
            layerReaderConnection((handlers) => {
              connect = handlers;
              handlers.onAccept(
                fakeReaderApi(
                  fakePdfEngine(async () => {
                    throw new Error("No PDF engine in this test");
                  }),
                ),
              );
              return () => {};
            }),
          ]),
        ),
      );
      const images = Context.get(context, ExcerptImageService);

      const before = yield* images.resolve(request);
      const publishResult = yield* f.publish(before);
      const first = savedPath(publishResult);
      connect!.onAccept(
        fakeReaderApi(
          fakePdfEngine(async () => {
            throw new Error("No PDF engine in this test");
          }),
          "updated-build",
        ),
      );
      const after = yield* images.resolve(request);
      const afterPublish = yield* f.publish(after);
      const second = savedPath(afterPublish);

      expect(after).toMatchObject({ provenance: "rendered" });
      assert(
        before.kind === "available" && after.kind === "available",
        "both resolutions answer an available image",
      );
      expect(after.identity.key).not.toBe(before.identity.key);
      expect(second).toBe(first);
      const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
      expect(readdirResult).toEqual([first.split("/").at(-1)]);
    }).pipe(Effect.scoped),
);
