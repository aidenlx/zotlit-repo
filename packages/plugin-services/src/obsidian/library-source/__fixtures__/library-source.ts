import { Duration, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import { AccountZotero } from "@zotlit/obsidian-kit/account-zotero.ts";

import type { OnlineAccessPorts } from "#obsidian/library-source/online-access.ts";
import type { LibrarySourcePorts } from "#obsidian/library-source/service.ts";
import { ReplicaRoot } from "#obsidian/library-source/service.ts";
import type { OriginDirectory, OriginEntry } from "#obsidian/library-source/stored-replica.ts";

export interface OriginSlot {
  readonly size: number;
  readonly lastModified: number;
}

export interface OriginTree {
  [name: string]: OriginTree | OriginSlot;
}

const isSlot = (entry: OriginTree | OriginSlot): entry is OriginSlot =>
  typeof entry.size === "number" && typeof entry.lastModified === "number";

function notFound(name: string): DOMException {
  return new DOMException(`No entry named ${name}`, "NotFoundError");
}

function notAFolder(name: string): DOMException {
  return new DOMException(`${name} is a file`, "TypeMismatchError");
}

const notEmptyError = {
  chromium: "InvalidModificationError",
  webkit: "UnknownError",
} as const;

export type Engine = keyof typeof notEmptyError;

export function originPools(
  tree: OriginTree,
  engine: Engine = "chromium",
  failedListings = 0,
): () => Promise<OriginDirectory> {
  let listingsToFail = failedListings;
  const directory = (folder: OriginTree): OriginDirectory => ({
    getDirectoryHandle: (name) => {
      const entry = folder[name];
      if (!entry) return Promise.reject(notFound(name));
      return isSlot(entry)
        ? Promise.reject(notAFolder(name))
        : Promise.resolve(directory(entry));
    },
    removeEntry: (name, options) => {
      const entry = folder[name];
      if (!entry) return Promise.reject(notFound(name));
      if (!isSlot(entry) && Object.keys(entry).length > 0 && !options.recursive)
        return Promise.reject(
          new DOMException(`${name} is not empty`, notEmptyError[engine]),
        );
      delete folder[name];
      return Promise.resolve();
    },
    values: () => {
      const entries = Object.entries(folder).map(([name, entry]): OriginEntry =>
        isSlot(entry)
          ? { kind: "file", name, getFile: () => Promise.resolve(entry) }
          : { kind: "directory", name, ...directory(entry) },
      );
      const iterator = entries.values();
      const fails = listingsToFail > 0;
      if (fails) listingsToFail -= 1;
      return {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            fails
              ? Promise.reject(
                  new DOMException("The listing failed", "UnknownError"),
                )
              : Promise.resolve(iterator.next()),
        }),
      };
    },
  });
  return () => Promise.resolve(directory(tree));
}

export const sleepArmed = (delay: Duration.Input) =>
  TestClock.testClockWith((clock) =>
    Effect.gen(function* () {
      const at = clock.stateUnsafe().timestamp + Duration.toMillis(delay);
      while (!clock.stateUnsafe().sleeps.some(([deadline]) => deadline === at))
        yield* Effect.yieldNow;
    }),
  );

const unreadAccess: OnlineAccessPorts = {
  read: () => Effect.succeed("key-refused"),
  openKeySettings: Effect.void,
};

export const withReplicaRoot =
  <A, E, R>(
    make: (ports: LibrarySourcePorts) => Layer.Layer<A, E, R>,
    account: AccountZotero["Service"] = Option.none(),
  ) =>
  (
    ports: Omit<LibrarySourcePorts, "onlineAccess"> &
      Partial<Pick<LibrarySourcePorts, "onlineAccess">> &
      ReplicaRoot["Service"],
  ) =>
    make({ onlineAccess: unreadAccess, ...ports }).pipe(
      Layer.provide([
        Layer.succeed(ReplicaRoot, ReplicaRoot.of(ports)),
        Layer.succeed(AccountZotero, account),
      ]),
    );
