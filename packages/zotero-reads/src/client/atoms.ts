import { Effect, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { held } from "@zotlit/obsidian-kit/view-atoms.ts";

import { changed, citationsStateChanged, searchIndex } from "./events.ts";
import type { ZoteroReadsState } from "./service.ts";
import { ZoteroReads, readsReadable, readsUnavailable } from "./service.ts";

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    ZoteroReads: ZoteroReads;
  }
}

export const zoteroRevisionAtom: Atom.Atom<number> = held(
  Stream.unwrap(
    Effect.gen(function* () {
      const zoteroReads = yield* ZoteroReads;
      return Stream.scan(
        changed(zoteroReads),
        () => 0,
        (revision) => revision + 1,
      );
    }),
  ),
  0,
);

export const searchIndexRevisionAtom: Atom.Atom<number> = held(
  Stream.unwrap(
    Effect.gen(function* () {
      const zoteroReads = yield* ZoteroReads;
      return Stream.scan(
        searchIndex(zoteroReads),
        () => 0,
        (revision) => revision + 1,
      );
    }),
  ),
  0,
);

export const citationsRevisionAtom: Atom.Atom<number> = held(
  Stream.unwrap(
    Effect.gen(function* () {
      const zoteroReads = yield* ZoteroReads;
      return Stream.scan(
        citationsStateChanged(zoteroReads),
        () => 0,
        (revision) => revision + 1,
      );
    }),
  ),
  0,
);

export const zoteroStateAtom: Atom.Atom<ZoteroReadsState> =
  held<ZoteroReadsState>(
    Stream.unwrap(Effect.map(ZoteroReads, (reads) => reads.changes)),
    {
      state: "loading",
      error: null,
      moved: false,
      dbFileMissing: false,
      activeReadMode: null,
    },
  );

export const zoteroUnavailableAtom = Atom.map(
  zoteroStateAtom,
  (state) => readsUnavailable(state) || (state.error !== null && state.moved),
);

export const zoteroTreeUnavailableAtom = Atom.map(
  zoteroStateAtom,
  (state) => readsUnavailable(state) || state.dbFileMissing,
);

export const zoteroQueryUnavailableRevisionAtom = held(
  Stream.unwrap(
    Effect.map(ZoteroReads, (reads) =>
      reads.events.pipe(
        Stream.filter(
          (event) =>
            event._tag === "degraded" || event._tag === "db-file-missing",
        ),
        Stream.scan(
          () => 0,
          (revision) => revision + 1,
        ),
      ),
    ),
  ),
  0,
);

export const zoteroReadyAtom = Atom.map(zoteroStateAtom, readsReadable);
