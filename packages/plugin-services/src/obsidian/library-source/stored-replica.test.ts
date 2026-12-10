import { expect, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { describe } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import type { OriginTree } from "./__fixtures__.ts";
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
        for (const id of [
          THIS_VAULT,
          BROKEN_POOL,
          NO_POOL,
          "backups",
          "",
          "/",
          "a/b",
          "undefined",
        ]) {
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
        const path = `/zotlit/${THIS_VAULT}`;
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
                  `${path} is in use`,
                  "NoModificationAllowedError",
                );
              },
            }),
          };
        };
        const error = yield* Effect.flip(
          removeOriginDirectory({ open, thisVault: THIS_VAULT }),
        );
        expect(error.message).toBe(m.settings_online_data_this_remove_failed());
      }),
  );

  it.effect(
    "removes the pool of this vault and keeps the folders of other vaults, also when it is already gone",
    () =>
      Effect.gen(function* () {
        const tree = device();
        const open = originPools(tree);
        yield* removeOriginDirectory({ open, thisVault: THIS_VAULT });
        expect(Object.keys(tree.zotlit!).sort()).toEqual(
          [
            BROKEN_POOL,
            OTHER_VAULT,
            NO_POOL,
            "backups",
            "language-pack",
          ].sort(),
        );
        yield* removeOriginDirectory({ open, thisVault: THIS_VAULT });
        yield* removeOriginDirectory({
          open: originPools({}),
          thisVault: THIS_VAULT,
        });
      }),
  );

  it.effect(
    "refuses to remove the pool of this vault when the vault ID does not have the form that Obsidian makes, and removes nothing",
    () =>
      Effect.gen(function* () {
        // "undefined" is the path part that an absent app ID gave.
        for (const id of ["", "/", "a/b", "undefined", "..", "zotlit"]) {
          const tree = device();
          const before = structuredClone(tree);
          const error = yield* Effect.flip(
            removeOriginDirectory({ open: originPools(tree), thisVault: id }),
          );
          expect(error).toMatchObject({
            _tag: "ReplicaFolderRefused",
            message: m.settings_online_data_this_id_refused({ id }),
          });
          expect(tree).toEqual(before);
        }
      }),
  );

  it.effect(
    "refuses to remove the pool of this vault when zotlit or the pool is not a folder",
    () =>
      Effect.gen(function* () {
        const placed = slot(10, "2026-10-01T09:00:00Z");
        for (const tree of [
          { zotlit: placed },
          { zotlit: { [THIS_VAULT]: placed } },
        ] satisfies OriginTree[]) {
          const before = structuredClone(tree);
          const error = yield* Effect.flip(
            removeOriginDirectory({
              open: originPools(tree),
              thisVault: THIS_VAULT,
            }),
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
