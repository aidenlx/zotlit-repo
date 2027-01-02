import type { RowTap } from "#core/library/row-tap.ts";
import type { LibrarySelection } from "#obsidian/library/model.ts";
import { Effect, Option, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { Component, Menu, Modifier, WorkspaceLeaf } from "obsidian";
import { ItemView, Keymap, Scope } from "obsidian";

import { inTextEntry } from "@zotlit/annotations/obsidian/pdf-annotation-editor/edit-gesture.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { holdScopeWhileFocused } from "@zotlit/obsidian-kit/focus-scope.ts";
import {
  menuAfterStillDrag,
  showMenuAtButton,
} from "@zotlit/obsidian-kit/menu.ts";
import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";
import {
  Workspace,
  workspaceTrigger,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { phoneStore } from "@zotlit/obsidian-kit/phone-store.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { keepFocusAboveKeyboard } from "@zotlit/obsidian-kit/sheet-host.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { held } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRegistryHandle } from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewServices } from "@zotlit/obsidian-kit/view-atoms.ts";
import {
  answerOf,
  latestSlot,
  makeViewRunner,
} from "@zotlit/obsidian-kit/view-runner.ts";
import type {
  LatestSlot,
  ViewRunner,
} from "@zotlit/obsidian-kit/view-runner.ts";
import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { libraryScopeStateAtom } from "@zotlit/plugin-services/obsidian/library-scope/atoms.ts";
import type {
  LibrarySync,
  SyncActionView,
} from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
import { notedItemKeysAtom } from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";
import { useLedgerAtom } from "@zotlit/plugin-services/obsidian/use-ledger/atoms.ts";
import {
  ITEM_ROW_ATTRIBUTE,
  ITEM_ROW_REVEALED_ATTRIBUTE,
  NO_ROWS,
} from "@zotlit/query-views/core/query-view/item-rows.ts";
import type {
  ItemRowGestures,
  ShownRows,
} from "@zotlit/query-views/core/query-view/item-rows.ts";
import type { OnDeviceFiles } from "@zotlit/query-views/core/query-view/on-device.ts";
import type { AnnotationViewLink } from "@zotlit/query-views/obsidian/annot-view/annotation-view-link.ts";
import { saveAsQueryFile } from "@zotlit/query-views/obsidian/annot-view/save-query-file.ts";
import { holdsPdf } from "@zotlit/query-views/obsidian/query-view/papers-layout.tsx";
import { QueryFileText } from "@zotlit/query-views/obsidian/query-view/query-file-text.ts";
import { QueryView } from "@zotlit/query-views/obsidian/query-view/view.tsx";
import type { QueryViewDeps } from "@zotlit/query-views/obsidian/query-view/view.tsx";
import type { PaperMenuItem } from "@zotlit/query-views/obsidian/search-view/paper-menu.ts";
import type { QueryViewValue } from "@zotlit/query-views/worker/item-query/query-view.ts";
import { composing } from "@zotlit/ui/ime.ts";
import type { Detent } from "@zotlit/ui/sheet-drag.ts";
import type { LibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import { ACCOUNT_ICON, AccountRow } from "./account-row.tsx";
import { itemNodeAtom } from "./atoms.ts";
import { DetailsSheet } from "./details-sheet.tsx";
import type {
  LibraryNode,
  LibraryViewDocument,
  LibraryViewLabels,
  LibraryViewQuery,
  ReadingStateFacet,
} from "./document.ts";
import {
  CARD_HEIGHT_DEFAULT,
  CARD_HEIGHT_MIN,
  CARD_WIDTH_DEFAULT,
  CARD_WIDTH_MIN,
  DEFAULT_LIBRARY_VIEW_DOCUMENT,
  LIBRARY_LAYOUTS,
  TREE_WIDTH_DEFAULT,
  TREE_WIDTH_MIN,
  libraryRowFields,
  libraryViewDefaults,
  libraryViewQuery,
  libraryViewQueryFileLeftOut,
  libraryViewQueryFileText,
  pruneExpanded,
  vaultPass,
  withCardClosed,
  withCardDisclosure,
  withCardWidth,
  withCardHeight,
  withExpanded,
  withFacets,
  withNode,
  withSearch,
  withTags,
  withTreeCollapsed,
  withTreeWidth,
} from "./document.ts";
import { renderHeading } from "./heading.tsx";
import type { LibraryWelcome, OpenLibraryWelcome } from "./host-port.ts";
import type { ItemActions } from "./item-actions.ts";
import { createItemDrag, refuseItemDrop } from "./item-drag.ts";
import { FACET_LABELS, LibraryTree } from "./library-tree.tsx";
import type { ZoteroSetupActions } from "./not-found.tsx";
import { ZoteroNotFound } from "./not-found.tsx";
import { PaneWidth } from "./pane-width.ts";
import { ReadingCard } from "./reading-card.tsx";
import { recentReason } from "./reason.ts";
import { rowMenu } from "./row-menu.ts";
import type { SearchFound } from "./search-box.tsx";
import { LibrarySearch } from "./search-box.tsx";
import type { PaneSize } from "./short-pane.ts";
import { SHORT_PANE, sizeWithoutKeyboard } from "./short-pane.ts";
import { LibraryViewStorage } from "./storage.ts";
import { scopeForLibrary } from "./tree-model.ts";

import { detailsChange } from "#core/library/details.ts";
import { ZOTLIT_MARK_ICON } from "#core/library/icon.ts";
import { answerRowTap } from "#core/library/row-tap.ts";
import { DetailsToggle } from "#obsidian/library/details-toggle.tsx";
import "./style.css";

import {
  makeLibraryModel,
  patchSelection,
  waitForRead,
} from "#obsidian/library/model.ts";

export const LIBRARY_VIEW_TYPE = "zotlit-library";

const SYNC_ICON = "refresh-cw";
const STOP_SYNC_ICON = "circle-stop";

export interface LibraryViewDeps extends QueryViewDeps {
  registry: ViewRegistryHandle;
  items: ItemActions;
  welcome: Option.Option<OpenLibraryWelcome>;
  onDevice: Option.Option<OnDeviceFiles>;
  sync: Option.Option<LibrarySync>;
  setupActions: ZoteroSetupActions;
  annotationView: AnnotationViewLink["Service"];
}

type RevealOutcome = "listed" | "not-listed" | "not-found" | "closed";

const OWN_KEYS =
  'a, button, [role="button"], [role="listbox"], [role="combobox"], [role="tree"], [data-library-card]';

interface LibraryFrame {
  readonly shell: HTMLElement;
  readonly frame: HTMLElement;
  readonly top: HTMLElement;
  readonly main: HTMLElement;
  readonly searchRow: HTMLElement;
  readonly hidden: string;
}

interface TreeElements {
  readonly pane: HTMLElement;
  readonly el: HTMLElement;
  readonly toggle: HTMLElement;
}

interface LibraryPlace {
  readonly paper: string;
  readonly detailsOpen: boolean;
}

const ENTER_ACTIONS: readonly (readonly [
  Modifier[],
  (items: ItemActions, key: string) => unknown,
])[] = [
  [[], (items, key) => items.openNote(key, false)],
  [["Mod"], (items, key) => items.openNote(key, "tab")],
  [["Shift"], (items, key) => items.openPdf(key, false)],
  [["Mod", "Shift"], (items, key) => items.openPdf(key, "tab")],
];

export class LibraryView extends ItemView {
  override scope: Scope;
  readonly query: QueryView;
  readonly tree: LibraryTree;
  readonly search: LibrarySearch;
  readonly card: ReadingCard;
  readonly welcome: LibraryWelcome | null;
  readonly #deps: LibraryViewDeps;
  readonly #storage: LibraryViewStorage;
  readonly #runner: ViewRunner;
  readonly #parts: Component[] = [];
  readonly #arrivals: LatestSlot<ViewServices>;
  readonly #reveals: LatestSlot<ViewServices>;
  readonly #moves: LatestSlot<ViewServices>;
  #arrived: Promise<void> = Promise.resolve();
  #shown: LibraryViewQuery | null = null;
  #found: SearchFound = { text: "" };
  readonly model = makeLibraryModel();
  #release: (() => void) | null;
  get selected(): LibrarySelection {
    return this.#deps.registry.get(this.model.selection);
  }
  #selectRow(
    patch:
      | Partial<LibrarySelection>
      | ((state: LibrarySelection) => LibrarySelection),
  ): void {
    this.#deps.registry.update(
      this.model.selection,
      typeof patch === "function" ? patch : patchSelection(patch),
    );
  }
  #hold(): () => void {
    const releases = [
      this.#deps.registry.mount(this.model.selection),
      this.#deps.registry.mount(useLedgerAtom),
      this.#deps.registry.mount(notedItemKeysAtom),
      this.#deps.registry.mount(libraryScopeStateAtom),
      this.#deps.files.saveAtQuit(this.#typedSearch).release,
    ];
    return () => {
      for (const release of releases) release();
    };
  }
  #cardEl: HTMLElement | null = null;
  #shellEl: HTMLElement | null = null;
  #columnEl: HTMLElement | null = null;
  #columnSize: Disposable | null = null;
  #cardWidth: PaneWidth | null = null;
  #cardHeight: PaneWidth | null = null;
  #treeWidth: PaneWidth | null = null;
  #details: DetailsToggle | null = null;
  #detailsSheet: DetailsSheet | null = null;
  #syncAction: HTMLElement | null = null;
  #syncShown: SyncActionView | null = null;
  #syncPressed = false;
  #listed: ShownRows = NO_ROWS;
  readonly #typedSearch = new QueryFileText({
    write: () =>
      this.#storage.keep("The Library View could not keep the search"),
  });

  constructor(leaf: WorkspaceLeaf, deps: LibraryViewDeps) {
    super(leaf);
    this.#deps = deps;
    this.#typedSearch.give(DEFAULT_LIBRARY_VIEW_DOCUMENT.search);
    this.#release = this.#hold();
    const runner = makeViewRunner(deps.registry);
    this.#runner = runner;
    this.#arrivals = latestSlot(runner.run);
    this.#reveals = latestSlot(runner.run);
    this.#moves = latestSlot(runner.run);
    const workspace = runner.runSync(Workspace);
    this.scope = new Scope(deps.app.scope);
    this.contentEl.addClass("zt-root", "zt-library-view", cn("zt:group/root"));
    this.contentEl.toggleAttribute("data-mobile", Platform.isMobile);
    this.contentEl.dataset.libraryView = "";
    this.welcome = Option.getOrNull(
      Option.map(deps.welcome, (open) =>
        open({
          registry: deps.registry,
          run: runner.run,
          el: this.contentEl.createDiv({ cls: cn("zt:shrink-0") }),
          searchLibrary: () => this.search.focus(),
        }),
      ),
    );
    this.#storage = new LibraryViewStorage(
      deps.registry,
      () => this.query.document.text,
    );
    const drag = createItemDrag({ app: deps.app, actions: deps.items });
    const menuOf = (item: PaperMenuItem) =>
      rowMenu(
        {
          actions: deps.items,
          literatureNotes: deps.literatureNotes,
          workspace: workspaceTrigger(workspace, runner.runSync),
        },
        item,
      );
    const rows: ItemRowGestures = {
      selection: {
        getState: () => this.selected,
        getInitialState: () => ({ key: null }),
        setState: (update) => {
          const now = this.selected;
          const next = typeof update === "function" ? update(now) : update;
          this.#selectRow(next);
        },
        subscribe: (listener) => {
          let previous = this.selected;
          return deps.registry.subscribe(this.model.selection, (state) => {
            const before = previous;
            previous = state;
            listener(state, before);
          });
        },
      },
      click: (key, event) => this.#tapRow("row", key, event),
      select: (key) => this.#selectRow({ key }),
      first: () =>
        this.query.state.getState().results?.records[0]?.row.indexedKey ?? null,
      open: (key, event) => {
        deps.items.openPdf(key, Keymap.isModEvent(event));
      },
      ...(Platform.isMobile && {
        pdfMark: (key: string, event: MouseEvent) =>
          this.#tapRow("pdf-mark", key, event),
      }),
      menu: (key, event) => {
        this.#selectRow({ key });
        const values = this.#rowValues(key);
        menuOf({
          indexedKey: key,
          pdf: values !== null && holdsPdf(values),
          isStandalone: values?.itemType === "attachment",
        }).showAtMouseEvent(event);
      },
      drag: (key, event) => {
        menuAfterStillDrag(event.nativeEvent);
        drag(
          {
            indexedKey: key,
            isStandalone: this.#rowValues(key)?.itemType === "attachment",
          },
          event,
        );
      },
      shown: (rows) => {
        this.#listed = rows;
      },
    };
    this.register(() => drag.cancel());
    this.#registerRowKeys();
    const onEscape = () => {
      const { leftSplit, rightSplit } = runner.runSync(workspace.sidebarRoots);
      const root = this.leaf.getRoot();
      if (root === leftSplit || root === rightSplit) return;
      return false as const;
    };
    this.query = new QueryView(deps, {
      scope: this.scope,
      sourcePath: () => "",
      context: () => undefined,
      // Recent follows the scope before the next `#show`, so that one change of the scope reads the list one time.
      libraries: () =>
        this.#shown!.node?.kind === "recent"
          ? this.#scope()
          : this.#shown!.libraries,
      rank: () => this.#shown!.rank,
      displayOnly: true,
      layouts: LIBRARY_LAYOUTS,
      defaults: () => libraryViewDefaults(this.tree.state.node),
      rowPass: () =>
        this.#shown &&
        vaultPass(this.#shown.vault, {
          find: (key) =>
            deps.registry.get(notedItemKeysAtom).has(key)
              ? { path: key, basename: key }
              : null,
        }),
      rows,
      onDevice: Option.getOrUndefined(deps.onDevice),
      fields: (view) => libraryRowFields(view, this.tree.state.node),
      reason: (row) => {
        if (this.tree.state.node.kind !== "recent") return null;
        return recentReason(row, deps.registry.get(useLedgerAtom));
      },
      empty: ({ fallback }) =>
        this.search.empty(this.tree.model, this.query.state, fallback),
      text: new QueryFileText({ write: () => this.#storage.save() }),
      saveAs: () => void this.#saveAs(),
      toolbar: "host",
      layout: { onEscape },
    });
    const parts = { ...deps, run: runner.run };
    this.card = new ReadingCard(parts, {
      menu: (item, button) => showMenuAtButton(menuOf(item), button),
      openInSidebar: deps.annotationView.showItem,
      close: () => this.#setDetails(false),
      keepDisclosure: (name, open) => {
        this.#saveDocument(
          "The Library View could not keep the Reading Card",
          (doc) => withCardDisclosure(doc, name, open),
        );
      },
      selectTag: (name) => {
        if (!this.tree.state.tags.includes(name)) this.tree.toggleTag(name);
        if (this.#detailsSheet) this.#setDetails(true);
      },
      row: (key) => this.#rowValues(key),
      stats: () => this.tree.model.stats,
      onEscape,
    });
    this.tree = new LibraryTree(parts, {
      select: (node) => this.#select(node),
      filter: (facets) => {
        this.#filter(facets);
        if (Platform.isPhone) this.tree.setOpen(false);
      },
      tag: (tags) => {
        this.#tag(tags);
        if (Platform.isPhone) this.tree.setOpen(false);
      },
      expand: (expanded) => this.#expand((doc) => withExpanded(doc, expanded)),
      prune: (know) => {
        const doc = this.#storage.document();
        if (pruneExpanded(doc, know) !== doc)
          this.#expand((now) => pruneExpanded(now, know));
      },
      collapse: (collapsed) => this.#collapseTree(collapsed),
    });
    this.search = new LibrarySearch(parts, {
      node: () => this.tree.state.node,
      scope: () => this.#scope(),
      found: (found) => this.#show(found),
      keep: (text) => {
        this.#storage.set((doc) => withSearch(doc, text));
        this.#typedSearch.edit(text, this.contentEl.win);
      },
    });
  }

  arrive(): void {
    const known = this.welcome?.known ?? true;
    const decided = this.welcome?.whenDecided ?? Effect.succeed(false);
    const { doc } = this.contentEl;
    const before = doc.activeElement;
    this.#arrived = answerOf(
      this.#arrivals.run(
        Effect.map(decided, (shown) => {
          // A focused box opens the on-screen keyboard over the list.
          if (shown || Platform.isMobile) return;
          if (
            !known &&
            (!this.contentEl.isConnected || doc.activeElement !== before)
          )
            return;
          this.search.focus();
        }),
      ),
      undefined,
    );
  }

  get arrived(): Promise<void> {
    return this.#arrived;
  }

  get searched(): Promise<void> {
    return this.search.settled;
  }

  override getViewType(): string {
    return LIBRARY_VIEW_TYPE;
  }

  #addWelcomeAction(welcome: LibraryWelcome): void {
    const action = this.addAction(
      "circle-help",
      m.library_view_help_action(),
      () => {
        if (welcome.shown) {
          welcome.dismiss();
          return;
        }
        this.#closeSheets();
        welcome.request();
      },
    );
    welcome.register(
      welcome.subscribeShown((shown) => {
        action.classList.toggle("is-active", shown);
        action.setAttribute("aria-pressed", String(shown));
      }),
    );
  }

  #addSyncAction(sync: LibrarySync): void {
    const action = this.addAction(SYNC_ICON, m.library_view_sync_action(), () =>
      this.#tapSync(sync),
    );
    action.dataset.librarySync = "";
    action.addClass(
      "zt-library-sync",
      cn("zt:motion-safe:data-running:*:animate-spin"),
    );
    this.#syncAction = action;
    this.#paintSync();
    this.register(
      this.#runner.subscribe(sync.changes, (shown) => {
        this.#syncShown = shown;
        this.#paintSync();
      }),
    );
  }

  #syncTap(): SyncActionView["tap"] {
    const shown = this.#syncShown;
    return !shown || shown.running || this.#syncPressed ? null : shown.tap;
  }

  #tapSync(sync: LibrarySync): void {
    const tap = this.#syncTap();
    if (tap === "open-key") this.#deps.setupActions.openKeySetting();
    if (tap === "open-settings") this.#deps.setupActions.openSettings();
    if (tap !== "sync") return;
    this.#syncPressed = true;
    this.#paintSync();
    this.#runner.run(sync.run).addObserver(() => {
      this.#syncPressed = false;
      this.#paintSync();
    });
  }

  #paintSync(): void {
    const action = this.#syncAction;
    if (!action) return;
    const shown = this.#syncShown;
    const running = this.#syncPressed || (shown?.running ?? false);
    action.toggleAttribute("data-running", running);
    action.toggleAttribute("data-problem", !running && shown?.problem === true);
    action.setAttribute("aria-disabled", String(this.#syncTap() === null));
    action.setAttribute(
      "aria-label",
      shown ? `${shown.title}\n${shown.status}` : m.library_view_sync_action(),
    );
  }

  override onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    const sync = Option.getOrNull(this.#deps.sync);
    const shown = this.#syncShown;
    if (!sync || !shown) return;
    const title = createFragment();
    title.append(shown.stop ? m.library_view_sync_stop() : shown.title);
    title.createDiv({
      text: shown.status,
      cls: cn("zt:text-(length:--font-ui-smaller) zt:text-(--text-muted)"),
    });
    menu.addItem((item) =>
      item
        .setSection(MENU_SECTION.action)
        .setIcon(shown.stop ? STOP_SYNC_ICON : SYNC_ICON)
        .setTitle(title)
        .setDisabled(!shown.stop && this.#syncTap() === null)
        .onClick(() =>
          shown.stop ? this.#runner.run(sync.stop) : this.#tapSync(sync),
        ),
    );
  }

  #addAccountEntry(treePane: HTMLElement | null): void {
    const entry = this.#runner.runSync(AccountEntry);
    if (Option.isNone(entry)) return;
    const activate = (anchor: HTMLElement) =>
      this.#runner.runSync(entry.value.activate(anchor));
    const action = this.addAction(
      ACCOUNT_ICON,
      m.library_view_account_action(),
      () => activate(action),
    );
    if (!treePane) return;
    this.#parts.push(
      new AccountRow(
        this.#deps.registry,
        treePane.createDiv({ cls: cn("zt:shrink-0") }),
        activate,
      ),
    );
  }

  override getDisplayText(): string {
    return m.library_view_name();
  }

  override getIcon(): string {
    return ZOTLIT_MARK_ICON;
  }

  #subscribeSelection(listener: (state: LibrarySelection) => void): () => void {
    return this.#deps.registry.subscribe(this.model.selection, listener);
  }

  #layOutCard({
    shell,
    frame,
    top,
    main,
    searchRow,
    hidden,
  }: LibraryFrame): HTMLElement {
    const phone = Platform.isPhone;
    const cardEl = frame
      .createDiv({ cls: cn("zt:contents", hidden) })
      .createDiv({
        cls: cn(
          "zt:@container/card zt:relative zt:flex zt:w-[var(--zt-library-card-width,24rem)] zt:shrink-0 zt:flex-col zt:min-h-0 zt:bg-(--zt-library-card-ground) zt:[--zt-library-card-ground:var(--background-primary)] zt:library-card-below:w-auto zt:library-card-below:h-[var(--zt-library-card-height,16rem)]",
        ),
        attr: phone ? {} : { "data-library-card": "" },
      });
    cardEl.hide();
    this.#cardEl = cardEl;
    const collapseCard = (collapsed: boolean) => {
      if (collapsed) this.#setCardHidden(true);
      else this.#showCard();
    };
    this.#cardWidth = new PaneWidth(
      cardEl,
      {
        list: main,
        shell,
        side: "start",
        property: "--zt-library-card-width",
        fallback: CARD_WIDTH_DEFAULT,
        min: CARD_WIDTH_MIN,
        cls: cn("zt:library-card-below:hidden"),
        hint: m.library_view_card_resize_hint(),
        attr: "data-library-card-resizer",
      },
      {
        app: this.#deps.app,
        stored: () => this.#storage.document().cardWidth,
        collapse: collapseCard,
        close: () => this.#setDetails(false),
        keep: (width) => {
          this.#saveDocument(
            "The Library View could not keep the card's width",
            (doc) => withCardWidth(doc, width),
          );
        },
      },
    );
    this.#cardHeight = new PaneWidth(
      cardEl,
      {
        list: top,
        shell,
        side: "top",
        property: "--zt-library-card-height",
        fallback: CARD_HEIGHT_DEFAULT,
        min: CARD_HEIGHT_MIN,
        cls: cn("zt:library-card-beside:hidden"),
        hint: m.library_view_card_resize_hint(),
        attr: "data-library-card-height-resizer",
      },
      {
        app: this.#deps.app,
        stored: () => this.#storage.document().cardHeight,
        collapse: collapseCard,
        close: () => this.#setDetails(false),
        keep: (height) => {
          this.#saveDocument(
            "The Library View could not keep the card's height",
            (doc) => withCardHeight(doc, height),
          );
        },
      },
    );
    this.#details = new DetailsToggle(
      searchRow.createDiv({
        cls: cn("zt:flex", hidden, phone && "zt:library-card-below:hidden"),
      }),
      () => this.#setDetails(!this.#detailsOpen),
    );
    return cardEl.createDiv({
      cls: cn("zt:flex zt:min-h-0 zt:flex-1 zt:flex-col"),
      attr: phone ? { "data-library-card": "" } : {},
    });
  }

  #layOutTree({ shell, top, main, searchRow }: LibraryFrame): TreeElements {
    const treePane = top.createDiv({
      prepend: true,
      cls: cn(
        "zt:library-tree-beside:relative zt:library-tree-over:hidden zt:w-[var(--zt-library-tree-width,14rem)] zt:group-data-mobile/root:library-tree-over:w-72 zt:shrink-0 zt:flex-col zt:library-tree-over:border-e-(length:--border-width) zt:border-(--divider-color) zt:bg-(--background-primary) zt:library-tree-beside:flex zt:library-tree-beside:group-data-tree-collapsed:hidden zt:library-tree-over:group-data-tree-open:flex zt:library-tree-over:absolute zt:library-tree-over:inset-y-0 zt:library-tree-over:start-0 zt:library-tree-over:max-w-[85%] zt:library-tree-over:z-(--layer-popover) zt:library-tree-over:shadow-(--shadow-s)",
      ),
      attr: { "data-library-tree": "" },
    });
    const treeEl = treePane.createDiv({
      cls: cn("zt:min-h-0 zt:flex-1 zt:overflow-y-auto zt:scroll-gutter"),
    });
    this.#treeWidth = new PaneWidth(
      treePane,
      {
        list: main,
        shell,
        side: "end",
        property: "--zt-library-tree-width",
        fallback: TREE_WIDTH_DEFAULT,
        min: TREE_WIDTH_MIN,
        cls: cn("zt:library-tree-over:hidden"),
        hint: m.library_view_tree_resize_hint(),
        attr: "data-library-tree-resizer",
      },
      {
        app: this.#deps.app,
        stored: () => this.#storage.document().treeWidth,
        collapse: (collapsed) =>
          shell.toggleAttribute(
            "data-tree-collapsed",
            collapsed || this.tree.state.collapsed,
          ),
        close: () => this.#collapseTree(true),
        keep: (width) => {
          this.#saveDocument(
            "The Library View could not keep the tree's width",
            (doc) => withTreeWidth(doc, width),
          );
        },
      },
    );
    this.#holdTreeKeys(treePane);
    main.addEventListener("pointerdown", (event) => {
      if (!this.tree.state.open) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest("[data-library-tree-toggle]")
      )
        return;
      this.tree.setOpen(false);
    });
    this.tree.register(
      this.tree.subscribe(({ open, collapsed }) => {
        shell.toggleAttribute("data-tree-open", open);
        shell.toggleAttribute("data-tree-collapsed", collapsed);
        this.#treeWidth?.apply();
        this.#cardWidth?.apply();
        this.#cardHeight?.apply();
      }),
    );
    this.tree.register(keepFocusAboveKeyboard(treeEl));
    return {
      pane: treePane,
      el: treeEl,
      toggle: searchRow.createDiv({ prepend: true, cls: cn("zt:contents") }),
    };
  }

  #layOutSheets(searchEl: HTMLElement): void {
    this.registerDomEvent(searchEl, "focusin", () => this.#closeSheets());
    const onScreen = new IntersectionObserver(
      (entries) => {
        if (entries.at(-1)!.intersectionRatio < 0.5) this.#closeSheets();
      },
      { threshold: 0.5 },
    );
    onScreen.observe(this.contentEl);
    this.register(() => onScreen.disconnect());
  }

  /** On a phone, the details lie in a sheet where the list leaves no room beside it. */
  #placeDetails(body: HTMLElement): void {
    const beside = this.#cardWidth!.beside();
    if (beside === (this.#detailsSheet === null)) return;
    const open = this.#detailsOpen && this.selected.key !== null;
    if (this.#detailsSheet) {
      this.#moveDetails("closed");
      this.#cardEl!.append(body);
      this.#detailsSheet.unmount();
      this.#detailsSheet = null;
    } else {
      body.remove();
      this.#detailsSheet = new DetailsSheet(body, {
        provide: (content) => this.query.layout.provide(content),
        moved: (detent) =>
          detent === "closed"
            ? this.#setDetails(false)
            : this.#moveDetails(detent),
      });
      if (open) this.#moveDetails("half");
    }
    this.#showCard();
  }

  #closeSheets(): void {
    this.tree.setOpen(false);
    this.#moveDetails("closed");
  }

  #moveDetails(detent: Detent): void {
    this.#detailsSheet?.show(detent);
    this.contentEl.toggleAttribute(
      "data-library-details-open",
      detent !== "closed",
    );
  }

  async #rebuild(): Promise<void> {
    const { leaf } = this;
    const { key: paper } = this.selected;
    const detailsOpen = this.#detailsOpen;
    await leaf.rebuildView();
    if (paper === null) return;
    // Obsidian keeps the state of a hidden tab until it builds the view.
    const libraryPlace: LibraryPlace = { paper, detailsOpen };
    leaf.setEphemeralState({ libraryPlace });
  }

  override setEphemeralState(state?: {
    readonly libraryPlace?: LibraryPlace;
  }): void {
    super.setEphemeralState(state);
    const place = state?.libraryPlace;
    if (!place) return;
    this.#selectRow({ key: place.paper });
    if (this.#detailsSheet && place.detailsOpen) this.#setDetails(true);
  }

  protected override async onOpen(): Promise<void> {
    this.#release ??= this.#hold();
    this.register(phoneStore.subscribe(() => void this.#rebuild()));
    this.registerDomEvent(this.contentEl, "dragover", refuseItemDrop);
    const column = this.contentEl.createDiv({
      cls: cn(
        "zt:@container/column zt:flex zt:h-full zt:flex-col zt:overflow-y-auto",
      ),
      attr: { "data-library-column": "" },
    });
    this.#columnEl = column;
    if (this.welcome) column.append(this.welcome.el);
    const shell = column.createDiv({
      cls: cn(
        "zt:group zt:relative zt:flex zt:min-h-[min(20rem,100%)] zt:flex-1 zt:overflow-hidden zt:library-card-below:not-data-zotero-missing:data-library-card-open:min-h-[min(36rem,100%)]",
      ),
      attr: { "data-library-shell": "" },
    });
    this.#shellEl = shell;
    const frame = shell.createDiv({
      cls: cn(
        "zt:flex zt:min-h-0 zt:min-w-0 zt:flex-1 zt:library-card-below:flex-col",
      ),
    });
    const top = frame.createDiv({
      cls: cn("zt:relative zt:flex zt:min-h-0 zt:min-w-0 zt:flex-1"),
    });
    const main = top.createDiv({
      cls: cn("zt:flex zt:min-h-0 zt:min-w-0 zt:flex-1 zt:flex-col"),
    });
    const hidden = cn("zt:group-data-zotero-missing:hidden");
    const searchRow = main.createDiv({
      cls: cn(
        "zt:flex zt:items-center zt:gap-(--size-2-2) zt:ps-(--zt-query-toolbar-inset-start) zt:pe-(--zt-query-toolbar-inset-end) zt:pt-(--size-4-2)",
      ),
      attr: { "data-library-search-row": "" },
    });
    const searchEl = searchRow.createDiv({
      cls: cn("zt:min-w-0 zt:flex-1", hidden),
    });
    const parts = { shell, frame, top, main, searchRow, hidden };
    const card = this.#layOutCard(parts);
    const phone = Platform.isPhone;
    const tree = phone ? null : this.#layOutTree(parts);
    if (phone) {
      this.#layOutSheets(searchEl);
      this.#placeDetails(card);
    }
    let size: PaneSize | undefined;
    this.#columnSize = observeResize(column, [column], () => {
      size = sizeWithoutKeyboard(size, {
        width: column.clientWidth,
        height: column.clientHeight,
      });
      column.toggleAttribute("data-library-short", size.height < SHORT_PANE);
      if (phone && size.width > 0) this.#placeDetails(card);
    });
    const note = main.createDiv();
    const header = main.createDiv();
    const list = main.createDiv({
      cls: cn("zt:flex zt:min-h-0 zt:flex-1 zt:flex-col"),
    });
    const shown = cn("zt:hidden zt:group-data-zotero-missing:block");
    this.#parts.push(
      new ZoteroNotFound(
        {
          registry: this.#deps.registry,
          run: this.#runner.run,
          setupActions: this.#deps.setupActions,
        },
        {
          shell,
          tree: tree?.el.createDiv({ cls: shown }) ?? null,
          list: list.createDiv({
            cls: cn(
              "zt:hidden zt:min-h-0 zt:flex-1 zt:flex-col zt:group-data-zotero-missing:flex",
            ),
          }),
          note,
        },
        () => void this.search.run(),
      ),
    );
    if (this.welcome) this.#parts.push(this.welcome);
    if (Option.isSome(this.#deps.sync))
      this.#addSyncAction(this.#deps.sync.value);
    this.#addAccountEntry(tree?.pane ?? null);
    for (const part of this.#parts) part.load();
    if (this.welcome) this.#addWelcomeAction(this.welcome);
    this.tree.load();
    if (tree) {
      this.tree.render(tree.el.createDiv({ cls: hidden }));
      this.tree.renderToggle(tree.toggle);
    }
    const heading = renderHeading(header, {
      tree: this.tree,
      query: this.query,
      search: this.search.header(this.query.state),
      clearFilters: () => this.#clearFilters(),
      syncProgress: Option.match(this.#deps.sync, {
        onNone: () => null,
        onSome: ({ changes }) =>
          held(
            Stream.map(changes, ({ running, status }) =>
              running ? status : null,
            ),
            null,
          ),
      }),
      phone,
    });
    this.query.register(() => heading.unmount());
    this.search.load();
    this.search.render(searchEl);
    this.query.load();
    this.query.render(
      list.createDiv({
        cls: cn("zt:flex zt:min-h-0 zt:flex-1 zt:flex-col", hidden),
      }),
    );
    this.card.load();
    this.card.render(card);
    this.card.register(
      this.#subscribeSelection(({ key }) => {
        if (key === null && this.#detailsSheet) {
          this.#moveDetails("closed");
          return;
        }
        this.card.show(key);
        if (key !== null) this.#revealCard();
      }),
    );
    this.query.register(
      this.query.state.subscribe(({ phase, results }) => {
        const { key } = this.selected;
        if (phase !== "ready" || key === null) return;
        if (!results?.rows.some((row) => row.indexedKey === key))
          this.#selectRow({ key: null });
      }),
    );
    this.query.register(
      this.#deps.registry.subscribe(useLedgerAtom, () => {
        if (this.#shown && this.tree.state.node.kind === "recent")
          this.query.contextChanged();
      }),
    );
    this.query.register(
      this.#deps.registry.subscribe(notedItemKeysAtom, () => {
        if (this.#shown && this.#shown.vault.length > 0) this.query.refresh();
      }),
    );

    if (!(await this.#storage.load())) return;
    const doc = this.#storage.document();
    this.#cardWidth?.load();
    this.#cardHeight?.load();
    this.#treeWidth?.load();
    this.tree.showCollapsed(doc.treeCollapsed === true);
    this.#showCard();
    this.card.showDisclosures(doc.card);
    this.tree.show(doc.node);
    this.tree.showExpanded(doc.expanded);
    this.tree.showFacets(doc.facets);
    this.tree.showTags(doc.tags);
    this.tree.refresh();
    await this.search.open(doc.search);
    void this.query.read.then(() => this.tree.showListRead());
  }

  #saveDocument(
    failureMessage: string,
    change?: (doc: LibraryViewDocument) => LibraryViewDocument,
  ): void {
    void this.#storage.keep(failureMessage, change);
  }

  #expand(change: (doc: LibraryViewDocument) => LibraryViewDocument): void {
    this.#saveDocument(
      "The Library View could not keep the open tree nodes",
      change,
    );
    this.tree.showExpanded(this.#storage.document().expanded);
  }

  #rowValues(key: string): Readonly<Record<string, QueryViewValue>> | null {
    return (
      this.query.state
        .getState()
        .results?.rows.find((row) => row.indexedKey === key)?.values ?? null
    );
  }

  #showCard(): void {
    const el = this.#cardEl;
    if (!el) return;
    const on = this.#storage.document().cardClosed !== true;
    this.#setCardHidden(!on || this.#detailsSheet !== null);
    this.#details?.show(on);
    this.#cardWidth?.apply();
    this.#cardHeight?.apply();
    this.#treeWidth?.apply();
  }

  #setCardHidden(hidden: boolean): void {
    if (!this.#cardEl) return;
    this.#cardEl.toggle(!hidden);
    this.#shellEl?.toggleAttribute("data-library-card-open", !hidden);
  }

  #revealCard(): void {
    const card = this.#cardEl;
    const column = this.#columnEl;
    if (!card || !column || !card.isShown()) return;
    const below =
      card.getBoundingClientRect().bottom -
      column.getBoundingClientRect().bottom;
    if (below > 0) column.scrollTop += below;
  }

  get #detailsOpen(): boolean {
    return this.#detailsSheet
      ? this.#detailsSheet.detent !== "closed"
      : this.#storage.document().cardClosed !== true;
  }

  #setDetails(on: boolean): void {
    const change = detailsChange(this.#detailsSheet ? "sheet" : "beside", on);
    if (change.in === "sheet") this.#moveDetails(change.detent);
    else {
      this.#saveDocument(
        "The Library View could not keep the item details",
        (doc) => withCardClosed(doc, change.cardClosed),
      );
      this.#showCard();
    }
    const row = this.#selectedRow();
    if (on) {
      if (row) this.#scrollTo(row);
    } else row?.focus();
  }

  #tapRow(tap: RowTap, key: string, event: MouseEvent): void {
    const answer = answerRowTap(tap, {
      touch: Platform.isMobile,
      card: this.#cardWidth?.beside() ? "beside" : "sheet",
      cardClosed: !this.#detailsOpen,
    });
    if (answer === "open-pdf") {
      this.#deps.items.openPdf(key, Keymap.isModEvent(event));
      return;
    }
    this.#selectRow({ key });
    if (answer === "select-and-show-card") this.#setDetails(true);
  }

  #collapseTree(collapsed: boolean): void {
    this.#saveDocument(
      "The Library View could not keep the tree collapsed",
      (doc) => withTreeCollapsed(doc, collapsed),
    );
    this.tree.setOpen(false);
    this.tree.showCollapsed(collapsed);
  }

  #registerRowKeys(): void {
    for (const [key, step] of [
      ["ArrowUp", -1],
      ["ArrowDown", 1],
    ] as const)
      this.scope.register([], key, (event) => {
        if (!this.#onList(event.target)) return;
        if (this.#move(step)) return false;
      });
    for (const [modifiers, act] of ENTER_ACTIONS)
      this.scope.register(modifiers, "Enter", (event) => {
        if (!this.#onList(event.target)) return;
        const key = this.#selectedRow()?.getAttribute(ITEM_ROW_ATTRIBUTE);
        if (!key) return;
        void act(this.#deps.items, key);
        return false;
      });
    this.scope.register([], " ", (event) => {
      if (!this.#onList(event.target) || !this.#selectedRow()) return;
      this.#setDetails(!this.#detailsOpen);
      return false;
    });
  }

  #holdTreeKeys(pane: HTMLElement): void {
    const { keymap } = this.#deps.app;
    const scope = new Scope(this.scope);
    scope.register([], "Escape", (event) => {
      if (composing(event)) return;
      if (inTextEntry(event.target) && this.tree.state.tagFilter) return;
      this.tree.setOpen(false);
      return false;
    });
    const keys = holdScopeWhileFocused(pane, scope, {
      keymap,
      when: () => this.tree.state.open,
    });
    this.tree.register(
      this.tree.subscribe(({ open }) => {
        if (!open) keys.release();
      }),
    );
    this.register(() => keys[Symbol.dispose]());
  }

  #onList(target: EventTarget | null): boolean {
    if (inTextEntry(target)) return false;
    return !(target instanceof Element && target.closest(OWN_KEYS) !== null);
  }

  #rows(): HTMLElement[] {
    return [
      ...this.contentEl.querySelectorAll<HTMLElement>(
        `[${ITEM_ROW_ATTRIBUTE}]`,
      ),
    ];
  }

  #selectedRow(): HTMLElement | undefined {
    const { key } = this.selected;
    return key === null ? undefined : this.#rowOf(key);
  }

  #rowOf(key: string): HTMLElement | undefined {
    return this.#rows().find(
      (row) => row.getAttribute(ITEM_ROW_ATTRIBUTE) === key,
    );
  }

  #move(step: -1 | 1): boolean {
    const { keys } = this.#listed;
    if (keys.length === 0) return false;
    const { key } = this.selected;
    const at = key === null ? -1 : keys.indexOf(key);
    const next =
      at === -1
        ? keys[0]!
        : keys[Math.min(Math.max(at + step, 0), keys.length - 1)]!;
    this.#selectRow({ key: next });
    this.#moves.run(
      Effect.map(this.#shownRow(next), (shown) => {
        if (shown && this.selected.key === next) this.#focus(shown);
      }),
    );
    return true;
  }

  #shownRow(key: string): Effect.Effect<HTMLElement | undefined> {
    return Effect.suspend(() => {
      const row = this.#rowOf(key);
      if (row) return Effect.succeed(row);
      return Effect.map(
        Effect.promise(() => yieldToMain()),
        () => this.#rowOf(key),
      );
    });
  }

  #focus(row: HTMLElement): void {
    row.focus({ preventScroll: true });
    this.#scrollTo(row);
  }

  #scrollTo(row: HTMLElement): void {
    if (this.#detailsSheet) {
      row.scrollIntoView({ block: "nearest" });
      return;
    }
    const key = row.getAttribute(ITEM_ROW_ATTRIBUTE);
    if (key !== null) this.#listed.scrollTo(key);
  }

  #flash(row: HTMLElement): void {
    row.removeAttribute(ITEM_ROW_REVEALED_ATTRIBUTE);
    row.getBoundingClientRect();
    row.setAttribute(ITEM_ROW_REVEALED_ATTRIBUTE, "");
    const ended = (event: AnimationEvent) => {
      if (event.target !== row) return;
      row.removeAttribute(ITEM_ROW_REVEALED_ATTRIBUTE);
      row.removeEventListener("animationend", ended);
    };
    row.addEventListener("animationend", ended);
  }

  reveal(indexedKey: string): Promise<RevealOutcome> {
    return answerOf(this.#reveals.run(this.#revealing(indexedKey)), "closed");
  }

  #revealing(indexedKey: string): Effect.Effect<RevealOutcome> {
    return Effect.gen({ self: this }, function* () {
      const node = yield* this.#itemNode(indexedKey);
      if (!node) return "not-found";
      if (this.tree.state.facets.length > 0) this.#filter([]);
      if (this.tree.state.tags.length > 0) this.#tag([]);
      if (this.search.state.text !== "") this.search.clear();
      this.#select(node);
      yield* this.search.whenSettled;
      yield* Effect.promise(() => this.query.settled);
      const listed = this.query.state
        .getState()
        .results?.rows.some((row) => row.indexedKey === indexedKey);
      if (!listed) {
        this.#selectRow({ key: null });
        return "not-listed";
      }
      this.#selectRow({ key: indexedKey });
      if (this.#detailsSheet) this.#setDetails(true);
      const row = yield* this.#shownRow(indexedKey);
      if (row) {
        this.#focus(row);
        this.#flash(row);
      }
      return "listed";
    });
  }

  #itemNode(indexedKey: string): Effect.Effect<LibraryNode | null> {
    const { registry } = this.#deps;
    const atom = itemNodeAtom(indexedKey);
    return Effect.scoped(
      Effect.andThen(
        AtomRegistry.mount(registry, atom),
        Effect.map(waitForRead(registry, atom), () =>
          Option.getOrNull(AsyncResult.value(registry.get(atom))),
        ),
      ),
    );
  }

  #select(node: LibraryNode): void {
    this.tree.show(node);
    this.#saveDocument(
      "The Library View could not keep the tree selection",
      (doc) => withNode(doc, node),
    );
    this.tree.showExpanded(this.#storage.document().expanded);
    this.#selectRow({ key: null });
    this.search.narrow();
    void this.search.run();
  }

  #filter(facets: readonly ReadingStateFacet[]): void {
    this.tree.showFacets(facets);
    this.#saveDocument("The Library View could not keep the facets", (doc) =>
      withFacets(doc, facets),
    );
    this.#show(this.#found);
  }

  #tag(tags: readonly string[]): void {
    this.tree.showTags(tags);
    this.#saveDocument(
      "The Library View could not keep the selected tags",
      (doc) => withTags(doc, tags),
    );
    this.#show(this.#found);
  }

  #clearFilters(): void {
    this.tree.showFacets([]);
    this.tree.showTags([]);
    this.#saveDocument("The Library View could not clear the filters", (doc) =>
      withTags(withFacets(doc, []), []),
    );
    this.#show(this.#found);
  }

  #show(found: SearchFound): void {
    this.#found = found;
    const { text, keys, everywhere } = found;
    this.#shown = libraryViewQuery(withSearch(this.#storage.document(), text), {
      labels: labels(),
      scope: this.#scope(),
      ...(keys && { keys }),
      ...(everywhere && { everywhere }),
    });
    this.tree.showListed(this.#shown.node !== null);
    this.query.setText(this.#shown.text);
    this.query.contextChanged();
  }

  #scope(): LibraryScope {
    return scopeForLibrary(this.#deps.registry.get(libraryScopeStateAtom));
  }

  async #saveAs(): Promise<void> {
    await this.query.flush();
    const doc = this.#storage.document();
    const leftOut = libraryViewQueryFileLeftOut(doc);
    await saveAsQueryFile(
      this.app,
      libraryViewQueryFileText(doc, { labels: labels() }),
      {
        name: this.tree.name,
        leftOut: [
          ...(leftOut.facets.length === 0
            ? []
            : [
                m.library_view_save_leaves_out_facets({
                  facets: new Intl.ListFormat(runtime.getLocale(), {
                    type: "conjunction",
                  }).format(
                    leftOut.facets.map((facet) => FACET_LABELS[facet]()),
                  ),
                }),
              ]),
          ...(leftOut.search ? [m.library_view_save_leaves_out_search()] : []),
        ],
      },
    );
  }

  protected override async onClose(): Promise<void> {
    if (!this.#release) return;
    this.#runner[Symbol.dispose]();
    this.#columnSize?.[Symbol.dispose]();
    this.#columnSize = null;
    this.#cardWidth?.unload();
    this.#cardHeight?.unload();
    this.#treeWidth?.unload();
    this.#details?.unmount();
    this.#detailsSheet?.unmount();
    this.#detailsSheet = null;
    const saving = this.#typedSearch.flush();
    this.search.unload();
    const flushing = this.query.flush();
    this.query.unload();
    this.card.unload();
    this.tree.unload();
    for (const part of this.#parts.splice(0)) part.unload();
    await saving;
    await flushing;
    this.#storage.close();
    this.#release?.();
    this.#release = null;
  }
}

function labels(): LibraryViewLabels {
  return {
    papers: m.library_view_papers_view_name(),
  };
}
