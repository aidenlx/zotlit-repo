import { Effect, Equal } from "effect";
import { Component } from "obsidian";
import type { KeyboardEvent, ReactNode } from "react";
import { useMemo, useSyncExternalStore } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import { SearchInput } from "@zotlit/obsidian-kit/components/obsidian/search-input.tsx";
import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { answerOf } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  openSearchTargetCommand,
  searchStateAtom,
} from "@zotlit/plugin-services/obsidian/item-lookup/atoms.ts";
import { searchGuidance } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { SearchTarget } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { QueryView } from "@zotlit/query-views/obsidian/query-view/view.tsx";
import { useUniqueId } from "@zotlit/ui";
import type {
  LibraryScope,
  LibrarySelector,
} from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { LibraryNode } from "./document.ts";
import type { HeaderSearch } from "./heading.tsx";
import type { SearchShown, SearchSession } from "./search-model.ts";
import {
  makeSearchModel,
  patchSearch,
  SearchModelProvider,
  searchShown,
  useSearchState,
} from "./search-model.ts";
import type { TreeModel } from "./tree-model.ts";
import { TreeModelProvider, useTreeState } from "./tree-model.ts";

import { waitForReads } from "#obsidian/library/model.ts";
import { TextAction } from "#obsidian/library/text-action.tsx";

export interface LibrarySearchDeps {
  registry: ViewRegistryHandle;
  run: ViewRun;
}

export interface SearchFound {
  readonly text: string;
  readonly keys?: readonly string[];
  readonly everywhere?: readonly LibrarySelector[];
  readonly unanswered?: "pending" | "failed";
}

export interface LibrarySearchHost {
  node: () => LibraryNode;
  scope: () => LibraryScope;
  found: (found: SearchFound) => void;
  keep: (text: string) => void;
}

export class LibrarySearch extends Component {
  readonly model = makeSearchModel();
  readonly registry;
  readonly #run;
  readonly #host;
  #release: (() => void) | null;
  #active = false;
  #lastFound: SearchFound | null = null;
  #shownFound: SearchFound | null = null;
  #shown: SearchShown | null = null;
  #input: HTMLInputElement | null = null;
  #roots: Root[] = [];

  constructor(deps: LibrarySearchDeps, host: LibrarySearchHost) {
    super();
    this.registry = deps.registry;
    this.#run = deps.run;
    this.#host = host;
    this.#release = this.registry.mount(this.model.session);
  }
  get state() {
    return this.registry.get(this.model.session);
  }
  #patch(patch: Partial<SearchSession>): void {
    this.registry.update(this.model.session, patchSearch(patch));
  }

  get whenSettled(): Effect.Effect<void> {
    return Effect.suspend(() =>
      this.#active
        ? Effect.map(waitForReads(this.registry, this.model.loaded), () => {
            if (this.#active)
              this.#publish(this.registry.get(this.model.found));
          })
        : Effect.void,
    );
  }
  get settled(): Promise<void> {
    return answerOf(this.#run(this.whenSettled), undefined);
  }

  #publish(found: SearchFound | null): void {
    if (found && found !== this.#lastFound) {
      this.#lastFound = found;
      this.#host.found(found);
    }
  }

  override onload(): void {
    this.#active = true;
    this.#release ??= this.registry.mount(this.model.session);
    this.register(
      this.registry.subscribe(this.model.found, (found) => {
        this.#publish(found);
      }),
    );
    this.register(() => {
      this.#release?.();
      this.#release = null;
    });
  }

  override onunload(): void {
    this.#active = false;
    for (const root of this.#roots) root.unmount();
    this.#roots = [];
  }

  open(text: string): Promise<void> {
    this.#patch({ text });
    return this.run();
  }

  type(text: string): void {
    this.#patch({ text, everywhere: this.#everywhere(text) });
    this.#host.keep(text);
    void this.run();
  }

  clear(): void {
    this.type("");
  }

  widen(): void {
    this.#patch({ everywhere: true });
    void this.run();
  }

  openTarget(target: SearchTarget): void {
    this.registry.set(openSearchTargetCommand, target);
  }

  narrow(): void {
    this.#patch({ everywhere: false });
  }

  focus(): void {
    this.#input?.focus();
  }

  get onRecent(): boolean {
    return this.#host.node().kind === "recent";
  }

  #everywhere(text: string): boolean {
    return text.trim() !== "" && this.state.everywhere;
  }

  run(): Promise<void> {
    this.#patch({
      request: { node: this.#host.node(), scope: this.#host.scope() },
    });
    return this.settled;
  }

  render(el: HTMLElement): void {
    const root = createRoot(el);
    root.render(
      <ViewRegistryProvider registry={this.registry}>
        <SearchModelProvider value={this.model}>
          <SearchBox search={this} />
        </SearchModelProvider>
      </ViewRegistryProvider>,
    );
    this.#roots.push(root);
  }

  #followShownFound(query: QueryView["state"]): () => void {
    let landed = query.getState().results;
    return query.subscribe(({ phase, results }) => {
      if (phase !== "ready" || results === landed) return;
      landed = results;
      this.#shownFound = this.#lastFound;
    });
  }

  subscribe(query: QueryView["state"]): HeaderSearch["subscribe"] {
    return (listener) => {
      const offs = [
        this.registry.subscribe(this.model.session, listener),
        this.registry.subscribe(searchStateAtom, listener),
        query.subscribe(listener),
      ];
      return () => {
        for (const off of offs) off();
      };
    };
  }

  header(query: QueryView["state"]): HeaderSearch {
    this.register(this.#followShownFound(query));
    const subscribe = this.subscribe(query);
    const everywhere = () => this.state.everywhere && !this.onRecent;
    const header: HeaderSearch = {
      subscribe,
      active: () => this.shown(query) !== null,
      summary: (selection) => {
        const shown = this.shown(query);
        if (shown?._tag === "Loading") return m.query_view_loading();
        if (shown?._tag !== "Answered") return null;
        return everywhere()
          ? m.library_view_search_matches_everywhere({ count: shown.matched })
          : m.library_view_search_matches({ selection, count: shown.matched });
      },
      title: () => {
        const shown = this.shown(query);
        if (shown?._tag === "Loading") return m.query_view_loading();
        if (shown?._tag !== "Answered") return null;
        return m.library_view_heading_search({
          count: shown.matched,
          query: this.state.text.trim(),
        });
      },
      everywhere: () => this.shown(query) !== null && everywhere(),
      action: (
        <SearchAllButton
          search={this}
          subscribe={subscribe}
          offered={() => {
            const shown = this.shown(query);
            return (
              !this.state.everywhere &&
              !this.onRecent &&
              (shown?._tag === "Loading" ||
                (shown?._tag === "Answered" && shown.matched !== 0))
            );
          }}
        />
      ),
    };
    return header;
  }

  shown(query: QueryView["state"]): SearchShown | null {
    if (this.state.text.trim() === "") return null;
    const next = searchShown(
      this.#shownFound,
      this.registry.get(searchStateAtom),
      query.getState(),
    );
    if (this.#shown === null || !Equal.equals(this.#shown, next))
      this.#shown = next;
    return this.#shown;
  }

  empty(
    tree: TreeModel,
    query: QueryView["state"],
    fallback: string,
  ): ReactNode {
    return (
      <ViewRegistryProvider registry={this.registry}>
        <SearchModelProvider value={this.model}>
          <TreeModelProvider value={tree}>
            <EmptyList search={this} query={query} fallback={fallback} />
          </TreeModelProvider>
        </SearchModelProvider>
      </ViewRegistryProvider>
    );
  }

  /** @internal The box's input, for {@link focus}. */
  attachInput(input: HTMLInputElement | null): void {
    this.#input = input;
  }
}

function SearchBox({ search }: { search: LibrarySearch }) {
  const text = useSearchState((s) => s.text);
  const label = useUniqueId();
  return (
    <div data-library-search="">
      <span id={label} className="zt:sr-only">
        {m.library_view_search_label()}
      </span>
      <SearchInput
        ref={(input) => search.attachInput(input)}
        type="text"
        aria-labelledby={label}
        className="zt:w-full"
        value={text}
        placeholder={m.library_view_search_placeholder()}
        clearLabel={m.library_view_search_clear()}
        onChange={(next) => search.type(next)}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key !== "Escape" || text === "") return;
          event.preventDefault();
          event.stopPropagation();
          search.clear();
        }}
      />
    </div>
  );
}

function EmptyList({
  search,
  query,
  fallback,
}: {
  search: LibrarySearch;
  query: QueryView["state"];
  fallback: string;
}) {
  const everywhere = useSearchState((s) => s.everywhere);
  const filters = useTreeState((s) => s.facets.length + s.tags.length);
  const subscribe = useMemo(() => search.subscribe(query), [search, query]);
  const shown = useSyncExternalStore(subscribe, () => search.shown(query));
  if (shown === null)
    return filters === 0 ? (
      fallback
    ) : (
      <p className="zt:m-0" data-library-empty="">
        {m.library_view_empty_facets()}
      </p>
    );
  if (shown._tag === "Failed")
    return (
      <div
        className="zt:flex zt:flex-col zt:items-center zt:gap-(--size-4-2) zt:text-muted-foreground"
        role="status"
        data-library-empty=""
        data-library-search-failed=""
      >
        <p className="zt:m-0 zt:text-balance">{m.query_view_failed()}</p>
        <p className="zt:m-0 zt:text-balance">
          {m.query_view_failure_internal()}
        </p>
      </div>
    );
  const guidance =
    shown._tag === "Answered" ? null : searchGuidance(shown.state);
  if (guidance) {
    const { action } = guidance;
    return (
      <div className="zt:flex zt:flex-col zt:items-center zt:gap-(--size-4-2) zt:text-muted-foreground">
        <p
          className="zt:m-0 zt:text-balance"
          role="status"
          data-library-empty=""
          {...{ [guidance.marker[0]]: guidance.marker[1] }}
        >
          {guidance.text}
        </p>
        {action && (
          <TextAction
            data-library-empty-action={actionName(action.target)}
            onActivate={() => search.openTarget(action.target)}
          >
            {action.label}
          </TextAction>
        )}
      </div>
    );
  }
  if (shown._tag === "Loading")
    return (
      <p className="zt:m-0" role="status" data-library-empty="">
        {m.query_view_loading()}
      </p>
    );
  const widen = !everywhere && !search.onRecent;
  return (
    <div className="zt:flex zt:flex-col zt:items-center zt:gap-(--size-4-2) zt:text-muted-foreground">
      <p className="zt:m-0 zt:text-balance" data-library-empty="">
        {widen
          ? m.library_view_empty_search_widen()
          : m.library_view_empty_search_clear()}
      </p>
      <TextAction
        data-library-empty-action={widen ? "widen" : "clear"}
        onActivate={() => (widen ? search.widen() : search.clear())}
      >
        {widen
          ? m.library_view_search_everywhere()
          : m.library_view_search_clear()}
      </TextAction>
    </div>
  );
}

const actionName = (target: SearchTarget): string =>
  target.kind === "setting"
    ? "open-settings"
    : target.kind === "pack-page"
      ? "open-pack"
      : "open-plugin";

function SearchAllButton({
  search,
  subscribe,
  offered,
}: {
  search: LibrarySearch;
  subscribe: HeaderSearch["subscribe"];
  offered: () => boolean;
}) {
  if (!useSyncExternalStore(subscribe, offered)) return null;
  return (
    <TextAction
      data-library-search-all=""
      className="zt:shrink-0 zt:group-data-zotero-missing:hidden"
      onActivate={() => search.widen()}
    >
      {m.library_view_search_everywhere()}
    </TextAction>
  );
}
