import type { PackLibraryDevice } from "#desktop/managed-binary/pack-library.ts";
import type { PackDevicePorts } from "#obsidian/managed-binary/__fixtures__/managed-binary.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import type { FileSystem, Scope } from "effect";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  PlatformError,
  SubscriptionRef,
} from "effect";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, assert, describe, expect } from "vitest";

import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { checkTokenizer } from "@zotlit/search-tokenizer/smoke.ts";
import { nodeReplicaDriver } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import { makeSearchTokenizer, SearchTokenizer } from "./service.ts";

import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "#obsidian/managed-binary/__fixtures__/managed-binary.ts";

const LIBRARY = hostLibrary();
const HOST_CASES =
  LIBRARY === null
    ? `the Search Tokenizer on this desktop (skipped: packages/search-tokenizer/libraries has no library for ${process.platform} ${process.arch})`
    : "the Search Tokenizer on this desktop";
const BYTES = new Uint8Array(LIBRARY === null ? [] : readFileSync(LIBRARY));
const SUFFIX = LIBRARY === null ? "" : extname(LIBRARY);
const NOT_A_LIBRARY = new Uint8Array(
  new TextEncoder().encode("not a shared library"),
);
const ENTRY = `search-tokenizer-${process.platform}-${process.arch}`;
const SHA256 = await sha256Hex(BYTES);

const root = mkdtempSync(join(tmpdir(), "zotlit-search-tokenizer-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let devices = 0;
const thisDevice = (): PackLibraryDevice & { readonly folder: string } => {
  const folder = join(root, `user-data-${++devices}`, "zotlit", "bin");
  return {
    folder,
    binDirectory: Effect.succeed(folder),
    platform: process.platform,
    arch: process.arch,
  };
};

const startTokenizer = (
  ports: PackDevicePorts,
  device: PackLibraryDevice,
  fileSystem: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
) =>
  Layer.build(
    Layer.effect(SearchTokenizer, makeSearchTokenizer(device)).pipe(
      Layer.provide([layerPackDevice({ required: ports }), fileSystem]),
    ),
  ).pipe(Effect.map((context) => Context.get(context, SearchTokenizer)));

const installed = (
  bytes: Uint8Array<ArrayBuffer>,
  { platform, arch }: Pick<PackLibraryDevice, "platform" | "arch"> = process,
) =>
  Effect.promise(async () => {
    const entries = { [`search-tokenizer-${platform}-${arch}`]: bytes };
    return packDevice(
      await packFile(entries),
      "1.2.0",
      await acceptedPins(entries),
    );
  });

const statusOf = (
  ports: PackDevicePorts,
  device: PackLibraryDevice,
  fileSystem?: Layer.Layer<FileSystem.FileSystem>,
) =>
  Effect.flatMap(
    startTokenizer(ports, device, fileSystem),
    ({ status }) => status,
  );

const fileOf = (
  ...args: Parameters<typeof statusOf>
): Effect.Effect<SearchTokenizerFile, never, Scope.Scope> =>
  Effect.map(statusOf(...args), (status) => {
    assert(status.kind === "ready", JSON.stringify(status));
    return status.file;
  });

const detailOf = (...args: Parameters<typeof statusOf>) =>
  Effect.map(statusOf(...args), (status) =>
    status.kind === "failed" ? status.detail : status.kind,
  );

const replicaConnectionTokenizes = (library: SearchTokenizerFile | null) => {
  const handle = nodeReplicaDriver(join(root, `replica-${++devices}`), {
    searchTokenizer: library,
  }).open("zotero-replica.sqlite");
  try {
    handle.exec(
      "create virtual table titles using fts5(title, tokenize='zotlit')",
    );
    return true;
  } catch {
    return false;
  } finally {
    handle.close();
  }
};

const renameRefusedOver = (held: Uint8Array) =>
  layerNodeFileSystemWith((fs) => ({
    rename: (_from, to) =>
      fs.writeFile(to, held).pipe(
        Effect.andThen(
          PlatformError.systemError({
            _tag: "PermissionDenied",
            module: "FileSystem",
            method: "rename",
            pathOrDescriptor: to,
            cause: new Error(`EPERM: operation not permitted, rename '${to}'`),
          }),
        ),
      ),
  }));

const smokeFailures = (library: string) => {
  using sqlite = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(sqlite, library);
  return checkTokenizer(
    {
      exec: (sql) => sqlite.exec(sql),
      rows: (sql, params) => sqlite.prepare(sql).all(...params),
    },
    false,
  );
};

describe("the Search Tokenizer on desktop", () => {
  it.effect("names the platform that the build pins no library for", () =>
    Effect.gen(function* () {
      const ports = yield* installed(NOT_A_LIBRARY);
      const status = yield* statusOf(ports, {
        ...thisDevice(),
        platform: "linux",
        arch: "ia32",
      });
      expect(status).toEqual({
        kind: "unsupported-platform",
        platform: "Linux ia32",
      });
    }).pipe(Effect.scoped),
  );

  it.effect(
    "names the folder it could not write to, with the system's text",
    () =>
      Effect.gen(function* () {
        const blocker = join(root, `blocker-${++devices}`);
        writeFileSync(blocker, "a file where a folder should be");
        const folder = join(blocker, "zotlit", "bin");
        const ports = yield* installed(NOT_A_LIBRARY);
        const detail = yield* detailOf(ports, {
          ...thisDevice(),
          binDirectory: Effect.succeed(folder),
        });
        expect(detail).toContain(folder);
        expect(detail).toContain("ENOTDIR");
      }).pipe(Effect.scoped),
  );

  it.effect("writes and loads nothing from a damaged pack", () =>
    Effect.gen(function* () {
      const device = thisDevice();
      const ports = yield* installed(NOT_A_LIBRARY);
      const other = yield* Effect.promise(() =>
        packFile({ [ENTRY]: new Uint8Array([1, 2, 3]) }),
      );
      ports.put(other);

      const status = yield* statusOf(ports, device);
      expect(status.kind).toBe("failed");
      const damaged = yield* SubscriptionRef.get(ports.damaged);
      expect(damaged).toBe(true);
      expect(existsSync(device.folder)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the system's own error for a library that the system refuses to load",
    () =>
      Effect.gen(function* () {
        const ports = yield* installed(NOT_A_LIBRARY);
        const name = `${yield* Effect.promise(() => sha256Hex(NOT_A_LIBRARY))}${SUFFIX}`;

        const detail = yield* detailOf(ports, thisDevice());
        expect(detail).toContain(name);
        expect(detail).not.toContain(`${name}${SUFFIX}`);
      }).pipe(Effect.scoped),
  );
});

describe.skipIf(LIBRARY === null)(HOST_CASES, () => {
  it.effect(
    "writes the library of its platform under its hash name, which gives the replica Worker's connection the tokenizer and the expected tokens",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const ports = yield* installed(BYTES);
        const file = yield* fileOf(ports, device);
        expect(file).toEqual({
          library: join(device.folder, `${SHA256}${SUFFIX}`),
          version: 1,
        });
        expect(readFileSync(file.library)).toEqual(Buffer.from(BYTES));
        expect(replicaConnectionTokenizes(file)).toBe(true);
        expect(replicaConnectionTokenizes(null)).toBe(false);
        expect(smokeFailures(file.library)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("reuses the file at the next start", () =>
    Effect.gen(function* () {
      const device = thisDevice();
      const ports = yield* installed(BYTES);
      const first = yield* fileOf(ports, device);
      const written = statSync(first.library);
      const again = yield* fileOf(ports, device);

      expect(again).toEqual(first);
      expect(statSync(again.library).mtimeMs).toBe(written.mtimeMs);
    }).pipe(Effect.scoped),
  );

  it.effect.skipIf(process.platform === "win32")(
    "at the next start, writes a changed file again, and leaves the file that a running window holds unchanged",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const ports = yield* installed(BYTES);
        const { library } = yield* fileOf(ports, device);
        const changed = readFileSync(library);
        changed[4096] = changed[4096]! ^ 0xff;
        writeFileSync(library, changed);
        const held = yield* Effect.acquireRelease(
          Effect.sync(() => openSync(library, "r")),
          (fd) => Effect.sync(() => closeSync(fd)),
        );

        const again = yield* fileOf(ports, device);
        expect(again.library).toBe(library);
        expect(readFileSync(held)).toEqual(changed);
        expect(readFileSync(library)).toEqual(Buffer.from(BYTES));
        expect(smokeFailures(library)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "gives the library to the next caller when the first one is interrupted during the write",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const renaming = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const ports = yield* installed(BYTES);
        const tokenizer = yield* startTokenizer(
          ports,
          device,
          layerNodeFileSystemWith((fs) => ({
            rename: (from, to) =>
              Deferred.succeed(renaming, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(fs.rename(from, to)),
              ),
          })),
        );
        const reading = yield* Effect.forkChild(tokenizer.status);
        yield* Deferred.await(renaming);
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(reading), {
          startImmediately: true,
        });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupting);

        const status = yield* tokenizer.status;
        expect(status.kind).toBe("ready");
        expect(readdirSync(device.folder)).toEqual([`${SHA256}${SUFFIX}`]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "uses the library that another window wrote first when the system refuses to replace it",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const ports = yield* installed(BYTES);
        const file = yield* fileOf(ports, device, renameRefusedOver(BYTES));
        expect(file.library).toBe(join(device.folder, `${SHA256}${SUFFIX}`));
        expect(readdirSync(device.folder)).toEqual([`${SHA256}${SUFFIX}`]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the refused write when the file in its place holds other bytes",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const ports = yield* installed(BYTES);
        const detail = yield* detailOf(
          ports,
          device,
          renameRefusedOver(NOT_A_LIBRARY),
        );
        expect(detail).toContain(device.folder);
        expect(detail).toContain("EPERM");
        expect(readdirSync(device.folder)).toEqual([`${SHA256}${SUFFIX}`]);
      }).pipe(Effect.scoped),
  );
});
