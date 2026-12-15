import { useAtomValue } from "@effect/atom-react";
import { Effect, Option } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { createContext, useContext } from "react";

import { viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { searchTerms } from "@zotlit/plugin-services/core/item-lookup/search-text.ts";
import { searchRerunAtom } from "@zotlit/plugin-services/obsidian/item-lookup/atoms.ts";
import type { SearchState } from "@zotlit/plugin-services/obsidian/item-lookup/search-state.ts";
import { ItemLookup } from "@zotlit/plugin-services/obsidian/item-lookup/service.ts";
import {
  libraryScopeStateAtom,
  resolvedLibraryScopeAtom,
} from "@zotlit/plugin-services/obsidian/library-scope/atoms.ts";
import type { QueryViewState } from "@zotlit/query-views/obsidian/query-view/view.tsx";
import {
  zoteroRevisionAtom,
  zoteroUnavailableAtom,
} from "@zotlit/zotero-reads/client/atoms.ts";
import type { LibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { LibraryNode } from "./document.ts";
import { LIBRARY_SEARCH_LIMIT, librariesOf } from "./document.ts";
import type { SearchFound } from "./search-box.tsx";
import { sameLibrary } from "./tree.ts";

export interface SearchSession {
  readonly text: string;
  readonly everywhere: boolean;
  readonly request: {
    readonly node: LibraryNode;
    readonly scope: LibraryScope;
  } | null;
}
export const patchSearch =
  (patch: Partial<SearchSession>) =>
  (state: SearchSession): SearchSession =>
    Object.entries(patch).every(
      ([key, value]) => state[key as keyof SearchSession] === value,
    )
      ? state
      : { ...state, ...patch };

export type SearchShown =
  | { readonly _tag: "Loading"; readonly state: SearchState }
  | { readonly _tag: "Answered"; readonly matched: number }
  | { readonly _tag: "CannotRun"; readonly state: SearchState }
  | { readonly _tag: "Failed" };

function waitsFor(state: SearchState): "nothing" | "itself" | "researcher" {
  switch (state._tag) {
    case "Idle":
    case "Ready":
      return "nothing";
    case "Building":
      return "itself";
    case "AwaitingCopy":
      return state.syncing ? "itself" : "researcher";
    case "Incomplete":
    case "Unavailable":
    case "ComponentMissing":
      return "researcher";
  }
}

export function searchShown(
  found: SearchFound | null,
  state: SearchState,
  { phase, results }: Pick<QueryViewState, "phase" | "results">,
): SearchShown {
  if (phase === "failed" || found?.unanswered === "failed")
    return { _tag: "Failed" };
  if (found?.unanswered === "pending" && waitsFor(state) === "researcher")
    return { _tag: "CannotRun", state };
  if (found?.unanswered === "pending" || !results)
    return { _tag: "Loading", state };
  return { _tag: "Answered", matched: results.matched };
}

const listedLibrariesAtom = Atom.map(
  libraryScopeStateAtom,
  (state) => state.all,
);

export function makeSearchModel() {
  const session = Atom.make<SearchSession>({
    text: "",
    everywhere: false,
    request: null,
  });
  const target = Atom.map(session, (state) => state.request);
  const loaded = viewRuntime.atom((get) => {
    const request = get(target);
    const { text, everywhere } = get.once(session);
    const { words } = searchTerms(text);
    if (!request) return Effect.succeed<SearchFound | null>(null);
    if (everywhere || request.node.kind === "recent")
      get(resolvedLibraryScopeAtom);
    if (words !== "") {
      get(listedLibrariesAtom);
      get(zoteroRevisionAtom);
      get(searchRerunAtom);
    }
    const readable = !get(zoteroUnavailableAtom);
    const libraryScope = get.once(libraryScopeStateAtom);
    const read = librariesOf(
      request.node,
      request.node.kind === "recent"
        ? libraryScope.current !== null &&
          libraryScope.current.available.length > 0
          ? {
              mode: "selected",
              libraries: libraryScope.current.available.map(
                ({ selector }) => selector,
              ),
            }
          : libraryScope.effective
        : request.scope,
    );
    const listed = everywhere ? libraryScope.current : libraryScope.all;
    const libraries =
      listed &&
      (everywhere
        ? listed.available
        : listed.available.filter(
            ({ selector }) =>
              read.mode === "all" ||
              read.libraries.some((library) => sameLibrary(library, selector)),
          ));
    const asked = {
      text,
      ...(everywhere && {
        everywhere: (libraries ?? []).map(({ selector }) => selector),
      }),
    } satisfies SearchFound;
    return Effect.gen(function* () {
      if (words === "" || !readable) return asked;
      const lookup = yield* ItemLookup;
      const hits = libraries
        ? yield* (yield* lookup.openSession).search(words, {
            limit: LIBRARY_SEARCH_LIMIT,
            libraries,
          })
        : [];
      const state = yield* lookup.state;
      return libraries && waitsFor(state) === "nothing"
        ? { ...asked, keys: hits.map(({ item }) => item.indexedKey) }
        : ({ ...asked, keys: [], unanswered: "pending" } satisfies SearchFound);
    }).pipe(
      Effect.catchTag("SearchFailed", () =>
        Effect.succeed<SearchFound>({
          ...asked,
          keys: [],
          unanswered: "failed",
        }),
      ),
      Effect.scoped,
    );
  });
  const found = Atom.map(loaded, (result) =>
    Option.getOrNull(AsyncResult.value(result)),
  );
  return { session, loaded, found };
}

export type SearchModel = ReturnType<typeof makeSearchModel>;

const SearchModelContext = createContext<SearchModel | null>(null);
export const SearchModelProvider = SearchModelContext.Provider;

export function useSearchState<A>(select: (state: SearchSession) => A): A {
  const model = useContext(SearchModelContext);
  if (!model)
    throw new Error("useSearchState must be used within SearchModelProvider");
  return useAtomValue(model.session, select);
}
