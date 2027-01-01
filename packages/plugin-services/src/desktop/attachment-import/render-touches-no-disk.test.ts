import type { SourceOrigin } from "#obsidian/attachment-import/tag.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer } from "effect";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";

import {
  attachmentImportFixture,
  noteImage,
} from "./__fixtures__/attachment-import.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";

/** Each file system call made while the disk is sealed, at any depth of the module (`promises.stat`, `realpathSync.native`). */
const disk = vi.hoisted(() => {
  const state = { sealed: false, calls: [] as string[] };
  const watched = new WeakMap<object, object>();
  const watch = <T extends object>(value: T, name: string): T => {
    const known = watched.get(value);
    if (known) return known as T;
    const proxy = new Proxy(value, {
      get(target, key, receiver) {
        const inner: unknown = Reflect.get(target, key, receiver);
        const own = Reflect.getOwnPropertyDescriptor(target, key);
        if (own && !own.configurable && !own.writable) return inner;
        if (key === "prototype" || key === "constructor") return inner;
        return (typeof inner === "function" || typeof inner === "object") &&
          inner !== null
          ? watch(inner, `${name}.${String(key)}`)
          : inner;
      },
      apply(fn, self, args) {
        if (state.sealed) state.calls.push(name);
        return Reflect.apply(fn as (...args: unknown[]) => unknown, self, args);
      },
    });
    watched.set(value, proxy);
    return proxy;
  };
  return { state, watch };
});

vi.mock("node:fs", async (load) => {
  const actual = await load<typeof import("node:fs")>();
  return {
    ...disk.watch(actual, "node:fs"),
    default: disk.watch(actual, "node:fs"),
  };
});
vi.mock("node:fs/promises", async (load) => {
  const actual = await load<typeof import("node:fs/promises")>();
  return {
    ...disk.watch(actual, "node:fs/promises"),
    default: disk.watch(actual, "node:fs/promises"),
  };
});

const watchedFileSystem = Layer.effect(
  FileSystem.FileSystem,
  Effect.map(FileSystem.FileSystem, (fs) => disk.watch(fs, "FileSystem")),
).pipe(Layer.provide(NodeFileSystem.layer));

const sealed = <A>(render: () => A): { result: A; calls: string[] } => {
  disk.state.calls = [];
  disk.state.sealed = true;
  try {
    return { result: render(), calls: disk.state.calls };
  } finally {
    disk.state.sealed = false;
  }
};

let dataDir: string;

beforeEach(async () => {
  dataDir = await realpath(
    await mkdtemp(join(tmpdir(), "zotlit-attachment-render-")),
  );
});

afterEach(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

const ORIGINS: readonly SourceOrigin[] = [
  "storage",
  "linked-base",
  "linked-absolute",
];

describe("attachment rendering", () => {
  it.effect.each(["copy", "link"] as const)(
    "renders a link with no file system call, and reads the file at the commit (images %s)",
    (images) =>
      Effect.gen(function* () {
        const baseDir = join(dataDir, "base");
        const files = {
          storage: join(dataDir, "storage", "KEY", "a.pdf"),
          "linked-base": join(baseDir, "b.pdf"),
          "linked-absolute": join(dataDir, "outside", "c.pdf"),
        };
        yield* Effect.forEach(
          [...Object.values(files), join(dataDir, "vault", "x")],
          (path) =>
            Effect.promise(async () => {
              await mkdir(join(path, ".."), { recursive: true });
              await writeFile(path, path);
            }),
          { concurrency: 1 },
        );
        const { service } = yield* attachmentImportFixture({
          defaults: platformDefaults,
          dataDir,
          baseAttachmentPath: baseDir,
          basePath: join(dataDir, "vault"),
          images,
          fileSystem: watchedFileSystem,
        });
        const batch = yield* service.prepare("Notes/A.md");

        const render = sealed(() =>
          ORIGINS.map((origin) => {
            const link = batch.link(noteImage(files[origin], { origin }));
            return [link(), link("alias", "#page=2")];
          }),
        );
        expect(
          render.calls,
          "the link render reads no disk: move a file system check to the commit",
        ).toEqual([]);

        disk.state.calls = [];
        disk.state.sealed = true;
        yield* Effect.exit(batch.commit()).pipe(
          Effect.ensuring(Effect.sync(() => (disk.state.sealed = false))),
        );
        expect(disk.state.calls).not.toEqual([]);
      }),
  );
});
