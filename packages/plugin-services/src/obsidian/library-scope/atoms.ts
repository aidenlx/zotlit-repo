import { Effect, Option, Stream } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { held } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  DEFAULT_LIBRARY_SCOPE,
  sameResolution,
} from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { LibraryScopeState } from "./service.ts";
import { LibraryScope } from "./service.ts";

export const libraryScopeStateAtom = held<LibraryScopeState>(
  Stream.unwrap(Effect.map(LibraryScope, (scope) => scope.changes)),
  {
    current: null,
    all: null,
    invalid: false,
    effective: DEFAULT_LIBRARY_SCOPE,
    libraryRows: null,
  },
);
export const resolvedLibraryScopeAtom = Atom.map(
  libraryScopeStateAtom,
  (state) => state.current,
);
export const availableLibrariesAtom = Atom.map(
  libraryScopeStateAtom,
  (state) => state.all?.available ?? [],
);

interface CountedScope {
  readonly state: LibraryScopeState | null;
  readonly revision: number;
}

const countedScopeAtom = Atom.make((get): CountedScope => {
  const last = Option.getOrElse(get.self<CountedScope>(), (): CountedScope => ({
    state: null,
    revision: 0,
  }));
  const state = get(libraryScopeStateAtom);
  // With no list of libraries yet, no query has an answer that this list makes old.
  if (state.all === null) return last;
  if (last.state === null) return { state, revision: 0 };
  return sameResolution(last.state.current, state.current) &&
    sameResolution(last.state.all, state.all)
    ? last
    : { state, revision: last.revision + 1 };
});

/** Counts the changes of the libraries that a query can read: those of the Library Scope, and all that Zotero has. */
export const libraryScopeRevisionAtom = Atom.map(
  countedScopeAtom,
  ({ revision }) => revision,
);

export const libraryRowsAtom = Atom.map(
  libraryScopeStateAtom,
  (state) => state.libraryRows,
);
