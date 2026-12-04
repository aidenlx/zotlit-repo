import type { PackDevicePorts } from "#obsidian/managed-binary/__fixtures__.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import type { FileSystem } from "effect";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  PlatformError,
  Stream,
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
import { afterAll, describe, expect } from "vitest";

import { layerNodeFileSystemWith } from "@zotlit/obsidian-desktop/__fixtures__/node-file-system.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";
import { sha256Hex } from "@zotlit/resource-pack/sha256.ts";
import { writePack } from "@zotlit/resource-pack/writer.ts";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { checkTokenizer } from "@zotlit/search-tokenizer/smoke.ts";
import { nodeReplicaDriver } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import type { SearchTokenizerFile } from "@zotlit/zotero-reads/desktop/replica-driver-node.ts";
import { loadSearchTokenizer } from "@zotlit/zotero-reads/desktop/search-tokenizer.ts";

import type { SearchTokenizerDevice } from "./service.ts";
import { makeSearchTokenizer, SearchTokenizer } from "./service.ts";

import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "#obsidian/managed-binary/__fixtures__.ts";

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
const PINS = await acceptedPins({ [ENTRY]: BYTES });

const root = mkdtempSync(join(tmpdir(), "zotlit-search-tokenizer-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let devices = 0;
const thisDevice = (): SearchTokenizerDevice & { readonly folder: string } => {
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
  device: SearchTokenizerDevice,
  fileSystem: Layer.Layer<FileSystem.FileSystem> = NodeFileSystem.layer,
) =>
  Layer.build(
    Layer.effect(SearchTokenizer, makeSearchTokenizer(device)).pipe(
      Layer.provide([layerPackDevice(ports), fileSystem]),
    ),
  ).pipe(Effect.map((context) => Context.get(context, SearchTokenizer)));

const installed = (
  entries: Readonly<Record<string, Uint8Array<ArrayBuffer>>>,
  pins: PackPins = PINS,
) =>
  Effect.promise(() => packFile(entries)).pipe(
    Effect.map((file) => packDevice(file, "1.2.0", pins)),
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
  it.effect("names the platform when the pack has no library for it", () =>
    Effect.gen(function* () {
      const acceptedPinsResult = yield* Effect.promise(() =>
        acceptedPins({ [ENTRY]: NOT_A_LIBRARY }),
      );
      const installedResult = yield* installed(
        { [ENTRY]: NOT_A_LIBRARY },
        acceptedPinsResult,
      );
      const tokenizer = yield* startTokenizer(installedResult, {
        ...thisDevice(),
        platform: "linux",
        arch: "ia32",
      });

      const checkResult = yield* tokenizer.check;
      expect(checkResult).toEqual({
        kind: "failed",
        detail: m.settings_search_tokenizer_unsupported({
          platform: "Linux ia32",
        }),
      });
      const library = yield* tokenizer.library;
      expect(library).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.effect(
    "asks for the pack before it names a platform with no library, when no pack is installed",
    () =>
      Effect.gen(function* () {
        const tokenizer = yield* startTokenizer(
          packDevice(null, "1.2.0", PINS),
          {
            ...thisDevice(),
            platform: "linux",
            arch: "ia32",
          },
        );

        const checkResult = yield* tokenizer.check;
        expect(checkResult).toEqual({ kind: "pack-absent" });
      }).pipe(Effect.scoped),
  );

  it.effect(
    "names the folder it could not write to, with the system's text",
    () =>
      Effect.gen(function* () {
        const blocker = join(root, `blocker-${++devices}`);
        writeFileSync(blocker, "a file where a folder should be");
        const folder = join(blocker, "zotlit", "bin");
        const acceptedPinsResult = yield* Effect.promise(() =>
          acceptedPins({ [ENTRY]: NOT_A_LIBRARY }),
        );
        const installedResult = yield* installed(
          { [ENTRY]: NOT_A_LIBRARY },
          acceptedPinsResult,
        );
        const tokenizer = yield* startTokenizer(installedResult, {
          ...thisDevice(),
          binDirectory: Effect.succeed(folder),
        });

        const status = yield* tokenizer.check;
        const detail = status.kind === "failed" ? status.detail : "";
        expect(
          detail.startsWith(
            m.settings_search_tokenizer_unwritable({ folder, error: "" }),
          ),
        ).toBe(true);
        expect(detail).toContain("ENOTDIR");
        const library = yield* tokenizer.library;
        expect(library).toBeNull();
      }).pipe(Effect.scoped),
  );
});

describe.skipIf(LIBRARY === null)(HOST_CASES, () => {
  it.effect(
    "writes the library of its platform under its hash name, which gives the replica Worker's connection the tokenizer and the expected tokens",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const installedResult = yield* installed({ [ENTRY]: BYTES });
        const tokenizer = yield* startTokenizer(installedResult, device);

        const checkResult = yield* tokenizer.check;
        expect(checkResult).toEqual({
          kind: "ready",
          version: "1.2.0",
        });
        const library = yield* tokenizer.library;
        expect(library).toEqual({
          library: join(device.folder, `${SHA256}${SUFFIX}`),
          version: 1,
        });
        expect(readFileSync(library!.library)).toEqual(Buffer.from(BYTES));
        expect(replicaConnectionTokenizes(library)).toBe(true);
        expect(replicaConnectionTokenizes(null)).toBe(false);
        expect(smokeFailures(library!.library)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect("reuses the file at the next start", () =>
    Effect.gen(function* () {
      const device = thisDevice();
      const ports = yield* installed({ [ENTRY]: BYTES });
      const first = yield* (yield* startTokenizer(ports, device)).library;
      const written = statSync(first!.library);
      const again = yield* (yield* startTokenizer(ports, device)).library;

      expect(again).toEqual(first);
      expect(statSync(again!.library).mtimeMs).toBe(written.mtimeMs);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "writes the file again from the pack when one byte of it changed",
    () =>
      Effect.gen(function* () {
        const installedResult = yield* installed({ [ENTRY]: BYTES });
        const tokenizer = yield* startTokenizer(installedResult, thisDevice());
        const { library } = (yield* tokenizer.library)!;
        const changed = readFileSync(library);
        changed[4096] = changed[4096]! ^ 0xff;
        writeFileSync(library, changed);

        expect((yield* tokenizer.library)?.library).toBe(library);
        expect(readFileSync(library)).toEqual(Buffer.from(BYTES));
        expect(smokeFailures(library)).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect.skipIf(process.platform === "win32")(
    "leaves the file that a running window holds unchanged when it writes the library again",
    () =>
      Effect.gen(function* () {
        const installedResult = yield* installed({ [ENTRY]: BYTES });
        const tokenizer = yield* startTokenizer(installedResult, thisDevice());
        const { library } = (yield* tokenizer.library)!;
        const changed = readFileSync(library);
        changed[4096] = changed[4096]! ^ 0xff;
        writeFileSync(library, changed);
        const held = yield* Effect.acquireRelease(
          Effect.sync(() => openSync(library, "r")),
          (fd) => Effect.sync(() => closeSync(fd)),
        );

        expect((yield* tokenizer.library)?.library).toBe(library);
        expect(readFileSync(held)).toEqual(changed);
        expect(readFileSync(library)).toEqual(Buffer.from(BYTES));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "finishes a write that has started when its caller is interrupted",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const renaming = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const installedResult = yield* installed({ [ENTRY]: BYTES });
        const tokenizer = yield* startTokenizer(
          installedResult,
          device,
          layerNodeFileSystemWith((fs) => ({
            rename: (from, to) =>
              Deferred.succeed(renaming, undefined).pipe(
                Effect.andThen(Deferred.await(release)),
                Effect.andThen(fs.rename(from, to)),
              ),
          })),
        );
        const reading = yield* Effect.forkChild(tokenizer.library);
        yield* Deferred.await(renaming);
        const interrupting = yield* Effect.forkChild(Fiber.interrupt(reading), {
          startImmediately: true,
        });
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(interrupting);

        expect(readdirSync(device.folder)).toEqual([`${SHA256}${SUFFIX}`]);
        expect(readFileSync(join(device.folder, `${SHA256}${SUFFIX}`))).toEqual(
          Buffer.from(BYTES),
        );
      }).pipe(Effect.scoped),
  );

  it.effect(
    "uses the library that another window wrote first when the system refuses to replace it",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const installedResult = yield* installed({ [ENTRY]: BYTES });
        const tokenizer = yield* startTokenizer(
          installedResult,
          device,
          renameRefusedOver(BYTES),
        );

        const checkResult = yield* tokenizer.check;
        expect(checkResult).toEqual({
          kind: "ready",
          version: "1.2.0",
        });
        expect((yield* tokenizer.library)?.library).toBe(
          join(device.folder, `${SHA256}${SUFFIX}`),
        );
        expect(readdirSync(device.folder)).toEqual([`${SHA256}${SUFFIX}`]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the refused write when the file in its place holds other bytes",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const installedResult = yield* installed({ [ENTRY]: BYTES });
        const tokenizer = yield* startTokenizer(
          installedResult,
          device,
          renameRefusedOver(NOT_A_LIBRARY),
        );

        const status = yield* tokenizer.check;
        const detail = status.kind === "failed" ? status.detail : "";
        expect(
          detail.startsWith(
            m.settings_search_tokenizer_unwritable({
              folder: device.folder,
              error: "",
            }),
          ),
        ).toBe(true);
        expect(detail).toContain("EPERM");
        const library = yield* tokenizer.library;
        expect(library).toBeNull();
        expect(readdirSync(device.folder)).toEqual([`${SHA256}${SUFFIX}`]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "writes and loads nothing from an entry with another hash, and says the pack is damaged",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const other = new Uint8Array(BYTES);
        other[4096] = other[4096]! ^ 0xff;
        const installedResult = yield* installed({ [ENTRY]: other });
        const tokenizer = yield* startTokenizer(installedResult, device);

        const checkResult = yield* tokenizer.check;
        expect(checkResult).toEqual({ kind: "pack-damaged" });
        const library = yield* tokenizer.library;
        expect(library).toBeNull();
        expect(existsSync(device.folder)).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "writes and loads nothing from a pack that holds the earlier library of version 1.1, and asks for a pack update",
    () =>
      Effect.gen(function* () {
        const device = thisDevice();
        const earlier = new Uint8Array(BYTES);
        earlier[4096] = earlier[4096]! ^ 0xff;
        const file = yield* Effect.promise(async () =>
          writePack({
            entries: [
              {
                name: ENTRY,
                bytes: earlier,
                sha256: await sha256Hex(earlier),
                upstreamVersion: "1.1",
              },
            ],
          }),
        );
        const acceptedPinsResult = yield* Effect.promise(() =>
          acceptedPins({ [ENTRY]: BYTES }, "1.2"),
        );
        const tokenizer = yield* startTokenizer(
          packDevice(file, "1.2.0", acceptedPinsResult),
          device,
        );

        const checkResult = yield* tokenizer.check;
        expect(checkResult).toEqual({ kind: "pack-outdated" });
        const library = yield* tokenizer.library;
        expect(library).toBeNull();
        expect(existsSync(device.folder)).toBe(false);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "shows the system's own error for a library that the system refuses to load",
    () =>
      Effect.gen(function* () {
        const garbage = NOT_A_LIBRARY;
        const acceptedPinsResult = yield* Effect.promise(() =>
          acceptedPins({ [ENTRY]: garbage }),
        );
        const installedResult = yield* installed(
          { [ENTRY]: garbage },
          acceptedPinsResult,
        );
        const tokenizer = yield* startTokenizer(installedResult, thisDevice());
        const name = `${yield* Effect.promise(() => sha256Hex(garbage))}${SUFFIX}`;

        const status = yield* tokenizer.check;
        expect(status.kind).toBe("failed");
        const detail = status.kind === "failed" ? status.detail : "";
        expect(detail).toMatch(
          m.settings_search_tokenizer_refused({ error: "" }),
        );
        expect(detail).toContain(name);
        expect(detail).not.toContain(`${name}${SUFFIX}`);
        const library = yield* tokenizer.library;
        expect(library).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.effect(
    "gives the library to the next start of the replica Worker after the pack appears",
    () =>
      Effect.gen(function* () {
        const ports = packDevice(null, "1.2.0", PINS);
        const tokenizer = yield* startTokenizer(ports, thisDevice());
        const checkResult = yield* tokenizer.check;
        expect(checkResult).toEqual({ kind: "pack-absent" });
        const library = yield* tokenizer.library;
        expect(library).toBeNull();

        const packFileResult = yield* Effect.promise(() =>
          packFile({ [ENTRY]: BYTES }),
        );
        ports.install(packFileResult);
        ports.announce();
        const ready = yield* Stream.runHead(
          Stream.filter(tokenizer.changes, ({ kind }) => kind === "ready"),
        );

        expect(Option.isSome(ready)).toBe(true);
        expect((yield* tokenizer.library)?.library).toMatch(SHA256);
      }).pipe(Effect.scoped),
  );
});
