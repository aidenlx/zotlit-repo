import type { Ask, AskInput, Hit, Paper } from "#core/search-view/model.ts";
import type { CitingReads } from "#obsidian/citing-papers/reads.ts";
import type { LiteratureNoteNavigation } from "#obsidian/query-view/note-ports.ts";
import * as Atom from "effect/reactivity/Atom";
import type {
  App,
  Menu,
  Plugin,
  ViewStateResult,
  WorkspaceLeaf,
} from "obsidian";
import { ItemView, Keymap, Scope } from "obsidian";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";

import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import {
  passageUri,
  zoteroUri,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { viewTargetOpener } from "@zotlit/annotations/obsidian/attachment-open/view-opener.ts";
import { searchWords } from "@zotlit/item-query";
import {
  focusBackOnHide,
  showMenuFromGesture,
} from "@zotlit/obsidian-kit/menu.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { markdownLink } from "@zotlit/shared/passage-label";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";
import { itemSelectUri } from "@zotlit/zotero-types/uri";

import { SearchViewBody } from "./body.tsx";
import type { CitationReads } from "./citation-reads.ts";
import { makeCitationReads } from "./citation-reads.ts";
import { followPapers } from "./follow-papers.ts";
import { openPaper } from "./open-paper.ts";
import type { PaperMenuItem } from "./paper-menu.ts";
import type { PdfSearch } from "./pdf-search.ts";
import type { SearchRunner } from "./runner.ts";
import { makeSearchRunner } from "./runner.ts";
import { askState, FIRST_ASK, savedAsk } from "./saved.ts";
import { onSearchData } from "./search-data.ts";
import type { SearchSurface } from "./surface.ts";
import "./style.css";
import type { ValueReads } from "./value-reads.ts";
import { makeValueReads } from "./value-reads.ts";

import { hitLinkLabel, pageLabelText } from "#core/search-view/hits.ts";
import { askOf, sameAsk } from "#core/search-view/model.ts";
import { readKinds } from "#core/search-view/tables.ts";
import { pageTarget } from "#obsidian/citing-papers/page-target.ts";
import { makeCitingReads } from "#obsidian/citing-papers/reads.ts";

export const SEARCH_VIEW_TYPE = "zotlit-search";

export const SEARCH_VIEW_ICON = "text-search";

interface SearchViewDeps {
  readonly registry: ViewRegistryHandle;
  readonly opener: Pick<TargetOpener["Service"], "open" | "withoutFile">;
  readonly navigation: Pick<LiteratureNoteNavigation["Service"], "openItem">;
  readonly paperMenu: (paper: PaperMenuItem) => Menu;
  readonly openSetting: (row: string) => void;
  readonly pdfs: PdfSearch;
}

const menuItemOf = ({ key, pdf, isStandalone }: Paper): PaperMenuItem => ({
  indexedKey: key,
  pdf,
  isStandalone,
});

const hitTarget = (hit: Hit): OpenTarget | null => {
  switch (hit.kind) {
    case "annotation":
      return {
        kind: "annotation",
        attachmentKey: hit.attachmentKey,
        annotationKey: hit.key,
        pageIndex: hit.pageIndex,
        pageLabel: hit.pageLabel,
      };
    case "page":
      return pageTarget({
        ...hit,
        passage: hit.text
          ? { ...hit.text, page: pageLabelText(hit) }
          : undefined,
      });
    case "abstract":
    case "match":
      return null;
  }
};

const hitHref = (paper: Paper, hit: Hit): string | null => {
  const target = hitTarget(hit);
  return target ? zoteroUri(target) : paperUri(paper.key);
};

const hitLink = (paper: Paper, hit: Hit): string | null => {
  const uri =
    hit.kind === "page"
      ? passageUri(hit.attachmentKey, hit.anchor)
      : hitHref(paper, hit);
  return uri && markdownLink(hitLinkLabel(paper, hit), uri);
};

const paperUri = (indexedKey: string) => {
  const parsed = parseIndexedKey(indexedKey);
  return parsed && itemSelectUri(parsed.key, parsed.groupID);
};

interface Session extends Disposable {
  readonly tasks: ViewRunner;
  readonly runner: SearchRunner;
  readonly citing: CitingReads;
  readonly citations: CitationReads;
  readonly values: ValueReads;
}

export class SearchView extends ItemView {
  readonly #deps: SearchViewDeps;
  readonly #asked = Atom.make<Ask>(FIRST_ASK);
  #session: Session | null = null;
  #root: Root | null = null;

  constructor(leaf: WorkspaceLeaf, deps: SearchViewDeps) {
    super(leaf);
    this.#deps = deps;
    this.contentEl.addClass("zt-root", "zt-search-view");
    // Obsidian sends the focus to the page body on Escape; in the view it stays where it is.
    this.scope = new Scope(this.app.scope);
    this.scope.register([], "Escape", () => false);
  }

  override getViewType(): string {
    return SEARCH_VIEW_TYPE;
  }

  override getDisplayText(): string {
    return m.search_view_name();
  }

  override getIcon(): string {
    return SEARCH_VIEW_ICON;
  }

  override getState(): Record<string, unknown> {
    return {
      ...super.getState(),
      ...askState(this.#deps.registry.get(this.#asked)),
    };
  }

  override async setState(
    state: unknown,
    result: ViewStateResult,
  ): Promise<void> {
    await super.setState(state, result);
    const saved = savedAsk(state);
    const { registry } = this.#deps;
    const { runner } = this.#start();
    if (
      sameAsk(registry.get(this.#asked), saved) &&
      registry.get(runner.state)._tag !== "Empty"
    )
      return;
    this.#ask(saved);
  }

  /** Sets the text of the search field, as a key of the person does. */
  setText(typed: string): void {
    this.#change({ typed });
  }

  get runner(): SearchRunner {
    return this.#start().runner;
  }

  focusSearch(): void {
    this.contentEl.querySelector<HTMLElement>("[data-search-field]")?.focus();
  }

  #start(): Session {
    if (this.#session) return this.#session;
    const { registry } = this.#deps;
    const release = registry.mount(this.#asked);
    const tasks = makeViewRunner(registry);
    const { pdfs } = this.#deps;
    const pageSource = () => pdfs.source(registry.get(pdfs.state));
    const runner = makeSearchRunner(registry, tasks, {
      pageSource,
      files: this.#deps.opener,
    });
    const citing = makeCitingReads(registry, tasks);
    const citations = makeCitationReads(registry, tasks);
    const stopFollowing = followPapers(registry, runner.state, {
      listed: (shown, { again }) => {
        citing.count(shown.papers.map(({ key }) => key));
        citations.read(shown, { again });
      },
      clear: () => {
        citing.clear();
        citations.clear();
      },
    });
    const values = makeValueReads(registry, tasks, {
      asks: (search) => {
        const words = search === null ? null : searchWords(search);
        const cloudPages = words === null ? null : pdfs.cloudPages(words);
        return {
          searchKinds: readKinds(
            registry.get(this.#asked).kinds,
            pageSource() === "on-device" || cloudPages !== null,
          ),
          ...(cloudPages !== null && { cloudPages }),
        };
      },
      pages: pdfs.state,
    });
    const session: Session = {
      tasks,
      runner,
      citing,
      citations,
      values,
      [Symbol.dispose]: () => {
        stopFollowing();
        citations[Symbol.dispose]();
        citing[Symbol.dispose]();
        runner[Symbol.dispose]();
        values[Symbol.dispose]();
        void tasks[Symbol.asyncDispose]();
        release();
      },
    };
    this.#session = session;
    return session;
  }

  #ask(next: Ask): void {
    this.#deps.registry.set(this.#asked, next);
    this.#start().runner.ask(next);
  }

  #change(change: Partial<AskInput>): void {
    const now = this.#deps.registry.get(this.#asked);
    const next = askOf({ ...now, ...change });
    if (sameAsk(now, next)) return;
    this.#ask(next);
    this.#start().tasks.runSync(
      Workspace.use((workspace) => workspace.requestSaveLayout),
    );
  }

  #openPaper(indexedKey: string, event: MouseEvent): void {
    this.#start().tasks.run(
      openPaper(this.#deps.navigation, indexedKey, Keymap.isModEvent(event)),
    );
  }

  #surface({ runner, citing, citations, values }: Session): SearchSurface {
    const { registry, opener, paperMenu, openSetting } = this.#deps;
    const readers = viewTargetOpener(registry, opener);
    const showMenu = (
      menu: Menu,
      row: HTMLElement,
      { event, first }: { event: MouseEvent | null; first: string },
    ) => {
      const focused = row.doc.activeElement;
      focusBackOnHide(
        menu,
        focused instanceof HTMLElement && row.contains(focused)
          ? focused
          : (row.querySelector<HTMLElement>(first) ?? row),
      );
      showMenuFromGesture(menu, row, event);
    };
    return {
      runner,
      citing,
      places: citations.places,
      readers,
      completion: {
        app: this.app,
        read: values.read,
        ask: (place) => values.ask(place),
      },
      asked: this.#asked,
      pdfs: this.#deps.pdfs.state,
      change: (change) => this.#change(change),
      openHit: (paper, hit, event) => {
        const target = hitTarget(hit);
        if (target) readers.open(target, Keymap.isModEvent(event));
        else this.#openPaper(paper.key, event);
      },
      openPaper: (paper, event) => this.#openPaper(paper.key, event),
      paperMenu: (paper, row, event) =>
        showMenu(paperMenu(menuItemOf(paper)), row, {
          event,
          first: "[data-search-title]",
        }),
      hitMenu: (paper, hit, { row, event }) => {
        const target = hitTarget(hit);
        const menu = paperMenu({
          ...menuItemOf(paper),
          hit: {
            open: target && ((pane) => readers.open(target, pane)),
            isWithoutFile: hit.kind === "page" && hit.isWithoutFile,
            link: hitLink(paper, hit),
          },
        });
        showMenu(menu, row, { event, first: "[data-search-hit]" });
      },
      paperHref: (paper) => paperUri(paper.key),
      hitHref,
      openSetting,
      focusSearch: () => this.focusSearch(),
    };
  }

  protected override async onOpen(): Promise<void> {
    const { registry } = this.#deps;
    const session = this.#start();
    this.register(
      onSearchData(registry, this.#deps.pdfs.revision, () => {
        session.runner.again();
        session.values.again();
      }),
    );
    this.#root = createRoot(this.contentEl);
    this.#root.render(
      <ViewRegistryProvider registry={registry}>
        <SearchViewBody surface={this.#surface(session)} />
      </ViewRegistryProvider>,
    );
  }

  protected override async onClose(): Promise<void> {
    this.#root?.unmount();
    this.#root = null;
    this.#session?.[Symbol.dispose]();
    this.#session = null;
  }
}

type SearchViewPlugin = Pick<
  Plugin,
  "registerView" | "addCommand" | "addRibbonIcon" | "app"
>;

export function registerSearchView(
  plugin: SearchViewPlugin,
  deps: SearchViewDeps,
): void {
  plugin.registerView(SEARCH_VIEW_TYPE, (leaf) => new SearchView(leaf, deps));
  const open = () => void openSearchView(plugin.app);
  plugin.addCommand({
    id: "open-search-view",
    name: m.command_open_search_view_name(),
    callback: open,
  });
  plugin.addRibbonIcon(
    SEARCH_VIEW_ICON,
    m.command_open_search_view_name(),
    open,
  );
}

export async function openSearchView(app: App): Promise<SearchView | null> {
  const { workspace } = app;
  let leaf = workspace.getLeavesOfType(SEARCH_VIEW_TYPE)[0];
  if (!leaf) {
    const right = workspace.getRightLeaf(false);
    if (!right) return null;
    leaf = right;
    await leaf.setViewState({ type: SEARCH_VIEW_TYPE, active: true });
  }
  await workspace.revealLeaf(leaf);
  const { view } = leaf;
  if (!(view instanceof SearchView)) return null;
  view.focusSearch();
  return view;
}
