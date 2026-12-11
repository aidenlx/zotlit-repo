import { expect, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { describe } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";
import { replicaDirectory } from "@zotlit/zotero-reads/client/web-worker.ts";

import type { Engine, OriginTree } from "./__fixtures__.ts";
import { originPools } from "./__fixtures__.ts";
import {
  listOtherPools,
  removeOriginDirectory,
  removeOtherPool,
} from "./stored-replica.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso).epochMilliseconds;

const THIS_VAULT = "1a2b3c4d5e6f7a80";
const OTHER_VAULT = "2b3c4d5e6f7a8091";
const BROKEN_POOL = "3c4d5e6f7a8091a2";
const NO_POOL = "4d5e6f7a8091a2b3";

const slot = (size: number, iso: string) => ({
  size,
  lastModified: at(iso),
});

const device = (): OriginTree => ({
  zotlit: {
    [THIS_VAULT]: { ".opaque": { a1: slot(8192, "2026-11-01T09:00:00Z") } },
    [BROKEN_POOL]: { ".opaque": slot(4096, "2026-11-02T09:00:00Z") },
    [OTHER_VAULT]: {
      ".opaque": {
        b1: slot(1_048_576, "2026-10-01T09:00:00Z"),
        b2: slot(4096, "2026-10-04T18:15:00Z"),
      },
    },
    [NO_POOL]: { "notes.json": slot(10, "2026-10-01T09:00:00Z") },
    backups: { ".opaque": { c1: slot(4096, "2026-10-01T09:00:00Z") } },
    "language-pack": { "zh-CN.json": slot(900, "2026-10-01T09:00:00Z") },
  },
  other: { "data.bin": slot(1, "2026-10-01T09:00:00Z") },
});

describe("the replica pools of other folders in the origin private file system", () => {
  it.effect(
    "lists each other pool folder of a vault ID with the sum of its slot files and their newest change, and skips this vault and every folder that is not a pool",
    () =>
      Effect.gen(function* () {
        const otherPools = yield* listOtherPools({
          open: originPools(device()),
          thisVault: THIS_VAULT,
        });
        expect(otherPools).toEqual([
          {
            id: OTHER_VAULT,
            holds: "library",
            bytes: 1_052_672,
            changed: DateTime.makeUnsafe("2026-10-04T18:15:00Z"),
          },
        ]);
      }),
  );

  it.effect("lists nothing before any vault stores data", () =>
    Effect.gen(function* () {
      const otherPools = yield* listOtherPools({
        open: originPools({}),
        thisVault: THIS_VAULT,
      });
      expect(otherPools).toEqual([]);
    }),
  );

  it.effect(
    "removes a pool folder after its confirmation, and refuses each folder that is not another vault's pool at that time",
    () =>
      Effect.gen(function* () {
        const tree = device();
        const open = originPools(tree);
        for (const id of [THIS_VAULT, BROKEN_POOL, NO_POOL, "backups"]) {
          const error = yield* Effect.flip(
            removeOtherPool({ open, thisVault: THIS_VAULT, target: id }),
          );
          expect(error).toMatchObject({
            _tag: "OtherDataRefused",
            message: m.settings_online_data_remove_refused({ id }),
          });
        }
        yield* removeOtherPool({
          open,
          thisVault: THIS_VAULT,
          target: OTHER_VAULT,
        });
        expect(Object.keys(tree.zotlit!).sort()).toEqual(
          [THIS_VAULT, BROKEN_POOL, NO_POOL, "backups", "language-pack"].sort(),
        );
      }),
  );

  it.effect(
    "answers success when the pool folder is already gone, also when no zotlit folder exists",
    () =>
      Effect.gen(function* () {
        const tree = device();
        const open = originPools(tree);
        yield* removeOtherPool({
          open,
          thisVault: THIS_VAULT,
          target: OTHER_VAULT,
        });
        yield* removeOtherPool({
          open,
          thisVault: THIS_VAULT,
          target: OTHER_VAULT,
        });
        yield* removeOtherPool({
          open: originPools({}),
          thisVault: THIS_VAULT,
          target: OTHER_VAULT,
        });
        expect(Object.keys(tree.zotlit!)).not.toContain(OTHER_VAULT);
      }),
  );

  it.effect(
    "names no path in the message when the pool of this vault cannot be removed",
    () =>
      Effect.gen(function* () {
        const directory = replicaDirectory(THIS_VAULT);
        const pools = originPools(device());
        const open = async () => {
          const root = await pools();
          const store = await root.getDirectoryHandle("zotlit");
          return {
            ...root,
            getDirectoryHandle: async () => ({
              ...store,
              removeEntry: async () => {
                throw new DOMException(
                  `${directory} is in use`,
                  "NoModificationAllowedError",
                );
              },
            }),
          };
        };
        const error = yield* Effect.flip(
          removeOriginDirectory(directory, open),
        );
        expect(error.message).toBe(m.settings_online_data_this_remove_failed());
      }),
  );

  const slotFile = slot(10, "2026-10-01T09:00:00Z");
  const vaults = (): OriginTree => ({
    zotlit: {
      [THIS_VAULT]: { ".opaque": { a1: slotFile } },
      documents: {
        "My Vault": { ".opaque": { b1: slotFile } },
        "Thèse 2026 – 文献": { ".opaque": { c1: slotFile } },
        A: { ".opaque": { d1: slotFile } },
        AB: { ".opaque": { e1: slotFile } },
      },
    },
  });
  const isFolder = (
    entry: OriginTree[string] | undefined,
  ): entry is OriginTree =>
    entry !== undefined && typeof entry.size !== "number";
  const folderAt = (tree: OriginTree, path: readonly string[]): OriginTree => {
    let folder = tree;
    for (const part of path) {
      const next = folder[part];
      if (!isFolder(next)) throw new Error(`${part} is not a folder`);
      folder = next;
    }
    return folder;
  };
  const without = (tree: OriginTree, path: readonly string[]): OriginTree => {
    const copy = structuredClone(tree);
    delete folderAt(copy, path.slice(0, -1))[path.at(-1)!];
    return copy;
  };

  const cases: readonly (readonly [
    string,
    string,
    readonly string[] | null,
  ])[] = [
    ["a 16-hex vault ID", THIS_VAULT, ["zotlit", THIS_VAULT]],
    [
      "an iOS vault path",
      "documents/My Vault",
      ["zotlit", "documents", "My Vault"],
    ],
    [
      "a vault name with spaces and non-ASCII letters that has no pool",
      "Thèse 2026 – 文献",
      null,
    ],
    [
      "an iOS path with spaces and non-ASCII letters",
      "documents/Thèse 2026 – 文献",
      ["zotlit", "documents", "Thèse 2026 – 文献"],
    ],
    [
      "an iOS vault whose name starts another vault's name",
      "documents/A",
      ["zotlit", "documents", "A"],
    ],
  ];

  it.effect.each(cases)(
    "removes exactly the pool folder that the store uses for %s, and keeps every other vault",
    ([, appId, removed]) =>
      Effect.gen(function* () {
        const tree = vaults();
        const before = structuredClone(tree);
        yield* removeOriginDirectory(
          replicaDirectory(appId),
          originPools(tree),
        );
        expect(tree).toEqual(
          removed === null ? before : without(before, removed),
        );
      }),
  );

  const kept = { "0123abcd.pdf": slotFile };
  const vaultFolders: readonly (readonly [string, OriginTree, OriginTree])[] = [
    [
      "an empty attachment folder",
      { ".opaque": { a1: slotFile }, files: {} },
      { [THIS_VAULT]: { files: {} } },
    ],
    [
      "an attachment folder with a kept file",
      { ".opaque": { a1: slotFile }, files: { ...kept } },
      { [THIS_VAULT]: { files: kept } },
    ],
    ["nothing else", { ".opaque": { a1: slotFile } }, {}],
    [
      "an attachment folder, after a removal that deleted the replica and stopped",
      { files: {} },
      { [THIS_VAULT]: { files: {} } },
    ],
  ];
  const engines: readonly Engine[] = ["webkit", "chromium"];

  it.effect.each(
    engines.flatMap((engine) =>
      vaultFolders.map(
        ([holds, folder, after]) => [engine, holds, folder, after] as const,
      ),
    ),
  )(
    "on %s, removes the replica of a vault folder that also holds %s, keeps the rest, and removes the vault folder once it is empty, also a second time",
    ([engine, , folder, after]) =>
      Effect.gen(function* () {
        const tree: OriginTree = {
          zotlit: { [THIS_VAULT]: structuredClone(folder) },
        };
        const open = originPools(tree, engine);
        yield* removeOriginDirectory(replicaDirectory(THIS_VAULT), open);
        yield* removeOriginDirectory(replicaDirectory(THIS_VAULT), open);
        expect(tree).toEqual({ zotlit: after });
      }),
  );

  it.effect.each(vaultFolders.filter(([, folder]) => ".opaque" in folder))(
    "when the listing of a vault folder that holds %s fails, removes the replica, keeps the vault folder, fails, and finishes at the next removal",
    ([, folder, after]) =>
      Effect.gen(function* () {
        const tree: OriginTree = {
          zotlit: { [THIS_VAULT]: structuredClone(folder) },
        };
        const open = originPools(tree, "webkit", 1);
        const error = yield* Effect.flip(
          removeOriginDirectory(replicaDirectory(THIS_VAULT), open),
        );
        expect(error.message).toBe(m.settings_online_data_this_remove_failed());
        const { ".opaque": _, ...rest } = folder;
        expect(tree).toEqual({ zotlit: { [THIS_VAULT]: rest } });
        yield* removeOriginDirectory(replicaDirectory(THIS_VAULT), open);
        expect(tree).toEqual({ zotlit: after });
      }),
  );

  it.effect(
    "removes one of two iOS vaults under documents and keeps the other whole, also when it is already gone",
    () =>
      Effect.gen(function* () {
        const tree = vaults();
        const open = originPools(tree);
        yield* removeOriginDirectory(
          replicaDirectory("documents/My Vault"),
          open,
        );
        yield* removeOriginDirectory(
          replicaDirectory("documents/My Vault"),
          open,
        );
        const documents = folderAt(tree, ["zotlit", "documents"]);
        expect(Object.keys(documents).sort()).toEqual([
          "A",
          "AB",
          "Thèse 2026 – 文献",
        ]);
        expect(documents.AB).toEqual(
          folderAt(vaults(), ["zotlit", "documents"]).AB,
        );
        yield* removeOriginDirectory(
          replicaDirectory(THIS_VAULT),
          originPools({}),
        );
      }),
  );

  it.effect.each(["", "/", ".", "..", "a/../..", "documents/..", "./."])(
    "removes nothing for the vault ID %j, which names the zotlit folder, a parent or a dot segment",
    (appId) =>
      Effect.gen(function* () {
        const tree = vaults();
        const before = structuredClone(tree);
        const error = yield* Effect.flip(
          removeOriginDirectory(replicaDirectory(appId), originPools(tree)),
        );
        expect(error.message).toBe(m.settings_online_data_this_remove_failed());
        expect(tree).toEqual(before);
      }),
  );

  it.effect(
    "refuses to remove the pool of this vault when zotlit or the pool is not a folder",
    () =>
      Effect.gen(function* () {
        for (const tree of [
          { zotlit: slotFile },
          { zotlit: { [THIS_VAULT]: slotFile } },
        ] satisfies OriginTree[]) {
          const before = structuredClone(tree);
          const error = yield* Effect.flip(
            removeOriginDirectory(
              replicaDirectory(THIS_VAULT),
              originPools(tree),
            ),
          );
          expect(error).toMatchObject({
            _tag: "ReplicaFolderRefused",
            message: m.settings_online_data_this_remove_refused({
              id: THIS_VAULT,
            }),
          });
          expect(tree).toEqual(before);
        }
      }),
  );

  it.effect(
    "names the reason in the language of ZotLit when the origin storage cannot be read",
    () =>
      Effect.gen(function* () {
        const open = () =>
          Promise.reject(new DOMException("denied", "SecurityError"));
        expect(
          (yield* Effect.flip(listOtherPools({ open, thisVault: THIS_VAULT })))
            .message,
        ).toBe(m.settings_online_data_others_unreadable());
      }),
  );
});
