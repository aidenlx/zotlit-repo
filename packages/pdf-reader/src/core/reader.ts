import type { PdfAnnotation } from "#/core/annotations/annotations.ts";
import type { AnnotationPopup } from "#/core/annotations/popup.tsx";
import type {
  ChromeModel,
  OutlineNode,
  SearchActions,
  ThumbnailPage,
} from "#/core/chrome/model.ts";
import type { Held } from "#/core/document/lifetime.ts";
import type { AttachContext } from "#/core/extensions/host.ts";
import type { Hit, Place } from "#/core/find/hits.ts";
import type { MenuItem, ReaderHost } from "#/core/host.ts";
import type {
  Chosen,
  ChosenState,
  PlacedWords,
  SelectionFeeder,
} from "#/core/selection/model.ts";
import type { Section } from "#/core/shell/contents.ts";
import type { Sides } from "#/core/shell/free-area.ts";
import type { Chapter } from "#/core/shell/progress.ts";
import type { ListWish } from "#/core/shell/state.ts";
import type { ShownOutline } from "#/core/state/outline.ts";
import type { Subpath } from "#/core/subpath/parse.ts";
import type { PlaceLink } from "#/core/subpath/quoted.ts";
import type { PageTheme } from "#/core/theme/theme.ts";
import type {
  ContextTarget,
  MountOptions,
  PdfRect,
  PdfReader,
  ReaderCommand,
  ReaderExtension,
  ReaderIntent,
  ReaderPage,
  ReaderPlace,
  ReaderState,
  SelectedText,
} from "#/core/types.ts";
import type {
  PageEvent,
  PageView,
  ReaderViewer,
  ScaleEvent,
} from "#/core/viewer/viewer.ts";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { composing } from "@zotlit/ui/ime.ts";

import { showPopup } from "./annotations/popup.tsx";
import type { ChromeElements } from "./chrome/root.tsx";
import { renderChrome } from "./chrome/root.tsx";

import {
  annotatedText,
  annotationDate,
  PageAnnotations,
  pagePoint,
  quadBoxes,
  showIcons,
} from "#/core/annotations/annotations.ts";
import { bindFocusRing } from "#/core/annotations/focus-ring.ts";
import { clipLinksUnderMarks } from "#/core/annotations/links-under-marks.ts";
import { DocumentLifetime } from "#/core/document/lifetime.ts";
import { renderPage } from "#/core/engine/render.ts";
import { Contributions } from "#/core/extensions/contributions.ts";
import { Emitter } from "#/core/extensions/events.ts";
import { Fence } from "#/core/extensions/fence.ts";
import { ExtensionHost } from "#/core/extensions/host.ts";
import { FindSession } from "#/core/find/find.ts";
import { excerptOf, firstWords, hitAt } from "#/core/find/hits.ts";
import { NO_CHOICES } from "#/core/find/list.ts";
import { offsetUnder } from "#/core/find/page-text.ts";
import { keepFocusWhenLayerGoes } from "#/core/input/page-focus.ts";
import {
  limitTabToAnnotationsInView,
  letClickFocusPages,
} from "#/core/input/tab-stops.ts";
import { turnWheelOn } from "#/core/input/wheel.ts";
import { bindZoomInput } from "#/core/input/zoom.ts";
import { logNow } from "#/core/internal/log.ts";
import {
  settleIn,
  forkIn,
  joinIn,
  reportFailure,
} from "#/core/internal/scheduler.ts";
import {
  builtInItems,
  cleanText,
  pageAlias,
  quoteText,
  selectedLayers,
  selectionRange,
} from "#/core/menus/menus.ts";
import { writePosition } from "#/core/persist/position.ts";
import { readRecent, withRecent, writeRecent } from "#/core/persist/recent.ts";
import {
  readFindOptions,
  readSearchDisplay,
  readSidebar,
  readPageLabels,
  readThemed,
  writeFindOptions,
  writeSearchDisplay,
  writeSidebar,
  writePageLabels,
  writeThemed,
} from "#/core/persist/settings.ts";
import {
  isChosen,
  pageAndNeighbors,
  sentenceOfPart,
} from "#/core/selection/model.ts";
import { NativeSelection } from "#/core/selection/native-selection.ts";
import { orderedEnds } from "#/core/selection/span.ts";
import { WordSteps } from "#/core/selection/steps.ts";
import { scrollToUncoverWords } from "#/core/selection/strip-place.ts";
import { wordsTarget } from "#/core/selection/target.ts";
import { OWN_PRESS, ReaderSelection } from "#/core/selection/text-selection.ts";
import { placeOf } from "#/core/shell/contents.ts";
import { firstListWidth } from "#/core/shell/dock-place.ts";
import {
  hasListIn,
  listTabs,
  openTab,
  tabAtKey,
} from "#/core/shell/list-tabs.ts";
import { Shell } from "#/core/shell/shell.ts";
import { isAtRest } from "#/core/shell/state.ts";
import { firstSize, Surroundings } from "#/core/shell/surroundings.ts";
import { Tools } from "#/core/shell/tools.ts";
import { makeReaderAtoms } from "#/core/state/atoms.ts";
import { displayRows } from "#/core/state/display.ts";
import { offeredNodes, unreadOutline } from "#/core/state/outline.ts";
import { intended, opened, scaled } from "#/core/state/transitions.ts";
import { clampZoom, stepped, zoomOf } from "#/core/state/zoom.ts";
import { parseSubpath } from "#/core/subpath/parse.ts";
import { placeLink, quotedLayers, quotedRects } from "#/core/subpath/quoted.ts";
import { plainPage, readPaper, samePageTheme } from "#/core/theme/theme.ts";
import { pointAt } from "#/core/viewer/anchor.ts";
import { chaptersReader } from "#/core/viewer/chapters.ts";
import { clientBox, clientFrame } from "#/core/viewer/client-frame.ts";
import { Navigation } from "#/core/viewer/navigation.ts";
import { boxIn, PageRegistry } from "#/core/viewer/pages.ts";
import { Progress } from "#/core/viewer/progress.ts";
import { createViewer, hasStarted, isPainted } from "#/core/viewer/viewer.ts";

const CLICK_SLOP = 5;
const DOUBLE_CLICK = { ms: 500, px: CLICK_SLOP };
const DOUBLE_TAP = { ms: 300, px: 30 };
const ROOM_AFTER_PAGES = "--pdfViewer-padding-bottom";

const TEXT_ENTRY = "input, textarea, select, [contenteditable]";

interface WindowSelection {
  readonly text: string;
  readonly rawText: string;
  readonly range: Range;
}

interface RawOutline {
  readonly title: string;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly dest?: string | readonly unknown[] | null;
  readonly url?: string | null;
  readonly action?: string | null;
  readonly items?: readonly RawOutline[];
}

function outlineOf(items: readonly RawOutline[]): OutlineNode[] {
  return items.map((item) => ({
    title: item.title,
    bold: item.bold === true,
    italic: item.italic === true,
    dest: item.dest ?? null,
    url: item.url ?? null,
    action: item.action ?? null,
    items: outlineOf(item.items ?? []),
  }));
}

function sameFindOptions(a: ReaderState["find"], b: ReaderState["find"]) {
  return (
    a.caseSensitive === b.caseSensitive &&
    a.highlightAll === b.highlightAll &&
    a.matchDiacritics === b.matchDiacritics &&
    a.entireWord === b.entireWord
  );
}

export interface LiveExtensions<H> {
  add(extension: ReaderExtension<H>, context: AttachContext<H>): void;
  remove(extension: ReaderExtension<H>): void;
}

export interface ExtensibleReader<H> {
  readonly reader: PdfReader;
  readonly extensions: LiveExtensions<H>;
}

function isPressedAgain(before: PointerEvent, event: PointerEvent): boolean {
  const { ms, px } = event.pointerType === "mouse" ? DOUBLE_CLICK : DOUBLE_TAP;
  return (
    event.timeStamp - before.timeStamp < ms &&
    Math.hypot(
      event.clientX - before.clientX,
      event.clientY - before.clientY,
    ) <= px
  );
}

class Reader<H> {
  readonly handle: PdfReader;
  readonly live: LiveExtensions<H>;
  readonly #options: MountOptions<H>;
  readonly #host: ReaderHost;
  readonly #atoms = makeReaderAtoms((error, phase) =>
    this.#host.report(error, { phase }),
  );
  readonly #emitter: Emitter;
  readonly #root: HTMLElement;
  readonly #shell: Shell;
  readonly #model: ChromeModel;
  readonly #tools: Tools;
  readonly #chrome: ChromeElements & Disposable;
  readonly #surroundings: Surroundings;
  readonly #contributions: Contributions;
  readonly #ownFence = new Fence({
    extension: null,
    report: (error, where) => this.#host.report(error, where),
    onFailure: () => {},
  });
  readonly #extensions: ExtensionHost<H>;
  readonly #mountSubpath: Subpath | null;
  readonly #stopWatch: () => void;
  readonly #stopTheme: () => void;
  readonly #stopSearchSources: readonly (() => void)[];
  readonly #viewer: ReaderViewer;
  readonly #pages: PageRegistry;
  readonly #find: FindSession;
  readonly #lifetime: DocumentLifetime<ReaderPlace>;
  readonly #navigation: Navigation;
  readonly #progress: Progress;
  readonly #chaptersOf = chaptersReader((dest) =>
    this.#navigation.destination(dest),
  );
  readonly #annotations = new PageAnnotations();
  readonly #touchSelection: ReaderSelection | null;
  readonly #nativeSelection: NativeSelection | null;
  readonly #steps: WordSteps;
  #waitingForHit: number | null = null;
  #popup: {
    readonly id: string;
    readonly pageIndex: number;
    readonly view: AnnotationPopup;
    readonly opener: HTMLElement | null;
  } | null = null;
  #press: AbortController | null = null;
  #pressOnMark: PointerEvent | null = null;
  #resize: ResizeObserver | null = null;
  #pane = "";
  #paneWidth = 0;
  #paperWidth = 0;
  #window: Window | null;
  #followed: ReaderState;
  #listKept: boolean;
  readonly #escapes: (() => boolean)[] = [];
  /** A drawing decodes each picture of its page at its full size. */
  readonly #drawing = Semaphore.makeUnsafe(1);
  #placedSections: readonly Section[] | null = null;
  #disposed = false;

  constructor(element: HTMLElement, options: MountOptions<H>) {
    this.#options = options;
    this.#host = options.host;
    this.#emitter = new Emitter((error, event) => {
      this.#host.report(error, { phase: `event:${event}` });
    });
    const document = element.ownerDocument;
    this.#window = document.defaultView;
    this.#root = document.createElement("div");
    this.#root.className =
      "zpr-root zpr:relative zpr:flex zpr:h-full zpr:flex-col";
    this.#root.dataset.zprPart = "root";
    this.#root.dataset.zprKind = options.kind;
    element.append(this.#root);
    const list = this.#restoreSettings();
    this.#listKept = list?.kept ?? false;
    this.#shell = new Shell({
      host: this.#host,
      atoms: this.#atoms,
      list,
      size: firstSize(this.#host, this.#root, this.#atoms.state.get().sidebar),
      dropSelection: () => void this.#feeder.clear(),
      restore: (place) => void this.#navigation.navigate({ place }, "history"),
      stepped: () => this.#shellStepped(),
    });
    this.#tools = new Tools({
      host: this.#host,
      atoms: this.#atoms,
      shell: this.#shell,
    });
    this.#steps = new WordSteps({
      host: this.#host,
      atoms: this.#atoms,
      shell: this.#shell,
      feeder: () => this.#feeder,
      window: () => this.#root.ownerDocument.defaultView!,
      searchFor: (words) => void this.#openSearch(words),
      openMenu: (words, at, first) => this.#openWordsMenu(words, at, first),
    });
    this.#model = this.#chromeModel();
    this.#chrome = renderChrome(this.#root, this.#model);
    [this.#viewer, this.#pages] = this.#buildViewer();
    this.#applyTheme();
    this.#followed = this.#atoms.state.get();
    this.#find = new FindSession(this.#viewer, {
      read: () => this.#atoms.state.get().find,
      update: (change) => {
        this.#atoms.update((state) => {
          const find = change(state.find);
          return find === state.find ? state : { ...state, find };
        });
        this.#lifetime.check();
      },
      show: (results, { isNewSearch }) => {
        const { choicesAtom, resultsAtom } = this.#atoms;
        if (isNewSearch) this.#atoms.write(choicesAtom, NO_CHOICES);
        this.#atoms.write(resultsAtom, results);
      },
      open: () => {
        this.#shell.send({ type: "press-search" });
        this.#follow();
      },
      chapters: () => this.#chapters(),
      inView: () => this.#placeInView(),
      providers: () => this.#atoms.contributed.get().search,
      goTo: (hit) => this.#goToHit(hit),
      remember: (query) => this.#remember(query),
    });
    this.#lifetime = new DocumentLifetime<ReaderPlace>({
      engine: options.engine,
      source: options.source,
      host: this.#host,
      root: this.#root,
      deferUntilVisible: options.deferUntilVisible === true,
      atoms: this.#atoms,
      emitter: this.#emitter,
      viewer: this.#viewer,
      pages: this.#pages,
      view: {
        theme: () => {
          this.#applyTheme();
        },
        firstPage: (held, kept) => this.#navigation.firstPage(held, kept),
        show: (held, kept) => this.#show(held, kept),
        resumed: () => this.#find.resume(),
        closing: () => this.#closing(),
        quiet: () => !this.#find.waiting && this.#navigation.quiet(),
      },
    });
    this.#mountSubpath = options.subpath ? parseSubpath(options.subpath) : null;
    this.#navigation = new Navigation({
      kind: options.kind,
      host: this.#host,
      atoms: this.#atoms,
      shell: this.#shell,
      emitter: this.#emitter,
      viewer: this.#viewer,
      pages: this.#pages,
      scroller: this.#chrome.scroller,
      mount: this.#mountSubpath,
      place: options.place ?? null,
      lifetime: this.#lifetime,
      arrives: (by) => {
        this.#find.dropLinked();
        this.#shell.send({
          type: by === "history" ? "host-moved" : "page-link-arrives",
        });
      },
      moved: () => this.#keep(),
    });
    this.#progress = new Progress({
      atoms: this.#atoms,
      viewer: this.#viewer,
      scroller: this.#chrome.scroller,
      pages: this.#chrome.viewer,
      chaptersOf: this.#chaptersOf,
      cause: () => this.#navigation.scrollCause(),
      foldBar: this.#canFold ? { shell: this.#shell, root: this.#root } : null,
    });
    this.#bindInput();
    this.#touchSelection = this.#host.ownTextSelection
      ? this.#makeTouchSelection()
      : null;
    this.#nativeSelection = this.#host.ownTextSelection
      ? null
      : new NativeSelection({
          host: this.#host,
          pages: this.#pages,
          scroller: this.#chrome.scroller,
          held: () => this.#lifetime.current,
          setChosen: (chosen) => this.#setChosen(chosen),
        });
    this.#contributions = new Contributions({
      kind: options.kind,
      atoms: this.#atoms,
      documentScope: () => this.#lifetime.current?.scope ?? null,
      onPutDownAsked: (request) => this.#shell.putDownAsked(request),
    });
    this.#stopSearchSources = [
      this.#atoms.contributed.subscribe((now, before) => {
        if (now.search !== before.search) this.#find.providersChanged();
      }),
      this.#atoms.registry.subscribe(this.#atoms.outlineAtom, () =>
        this.#find.outlineChanged(),
      ),
    ];
    this.#surroundings = new Surroundings({
      host: this.#host,
      kind: options.kind,
      root: this.#root,
      scroller: this.#chrome.scroller,
      shell: this.#shell,
      list: () => this.#atoms.state.get().sidebar,
      headerPlace: options.listButtonPlace,
      onListRoom: (room) => {
        const { registry, listRoomAtom } = this.#atoms;
        const { fitsBeside, headerInSight } = registry.get(listRoomAtom);
        if (
          fitsBeside !== room.fitsBeside ||
          headerInSight !== room.headerInSight
        )
          this.#atoms.write(listRoomAtom, room);
      },
      edgeChanged: () => this.#followPane(),
      signal: this.#viewer.signal,
    });
    this.handle = this.#makeHandle();
    this.#extensions = new ExtensionHost({
      host: this.#host,
      reader: this.handle,
      contributions: this.#contributions,
      dropLayer: (id) => this.#pages.dropLayer(id),
    });
    this.live = {
      add: (extension, context) => this.#extensions.add(extension, context),
      remove: (extension) => this.#extensions.remove(extension),
    };
    this.#extensions.attach(options.extensions ?? [], {
      host: options.hostContext,
      subpath: this.#mountSubpath,
    });
    const { source } = options;
    this.#stopWatch =
      source.watch?.((reason?: "changed") => {
        if (reason === "changed") {
          this.#lifetime.fileChanged();
          return;
        }
        logNow(
          this.#host,
          "document",
          Effect.logDebug(
            "The source changed, so the reader loads it again",
          ).pipe(Effect.annotateLogs({ source: source.key })),
        );
        this.#reload();
      }) ?? (() => {});
    this.#stopTheme =
      this.#host.watchTheme?.(() => this.#themeChanged()) ?? (() => {});
    this.#observeResize();
    this.#lifetime.open();
  }

  #buildViewer(): [ReaderViewer, PageRegistry] {
    const viewer = createViewer({
      container: this.#chrome.scroller,
      viewer: this.#chrome.viewer,
      removePageBorders: this.#options.kind !== "view",
      t: (key, vars) => this.#host.t(key, vars),
    });
    const pages = new PageRegistry(viewer, (page) => this.#rendered(page));
    viewer.on("updateviewarea", () => this.#seeContents());
    viewer.on<PageEvent>("pagerender", (event) => pages.started(event));
    viewer.on<PageEvent>("pagerendered", (event) => {
      if (event.error)
        logNow(
          this.#host,
          "document",
          Effect.logWarning("Could not render a page").pipe(
            Effect.annotateLogs({
              source: this.#options.source.key,
              page: event.pageNumber,
              error: event.error,
            }),
          ),
        );
      pages.painted(event);
    });
    viewer.on<PageEvent>("textlayerrendered", (event) => {
      letClickFocusPages(pages.view(event.pageNumber - 1)?.textLayer?.div);
      pages.textPainted(event);
    });
    viewer.on<ScaleEvent>("scalechanging", (event) => {
      this.#atoms.update((state) =>
        scaled(
          state,
          event.scale,
          state.zoom === "column"
            ? "column"
            : zoomOf(event.presetValue, event.scale),
        ),
      );
    });
    viewer.on<PageEvent>("annotationlayerrendered", (event) => {
      const view = pages.view(event.pageNumber - 1);
      if (!view) return;
      void this.#annotations.of(view);
      showIcons(view.div, (key, vars) => this.#host.t(key, vars));
      clipLinksUnderMarks(view.div);
    });
    viewer.on<PageEvent>("linkannotationsadded", (event) => {
      const view = pages.view(event.pageNumber - 1);
      if (view) clipLinksUnderMarks(view.div);
    });
    viewer.on<{ readonly query: string | readonly string[] }>(
      "findfromurlhash",
      ({ query }) => {
        this.#find.fromHash(
          typeof query === "string" ? query : query.join(" "),
        );
      },
    );
    return [viewer, pages];
  }

  #restoreSettings(): ListWish | undefined {
    const host = this.#host;
    const find = readFindOptions(host);
    const stored = this.#options.kind === "view" ? readSidebar(host) : null;
    const showPageLabels = readPageLabels(host);
    const display = readSearchDisplay(host);
    if (display) this.#atoms.write(this.#atoms.searchDisplayAtom, display);
    const { kept = false, ...sidebar } = stored ?? {
      width: firstListWidth(host.platform.touchScreen),
    };
    this.#atoms.update((state) =>
      intended(state, {
        sidebar,
        ...(find ? { find } : {}),
        showPageLabels,
      }),
    );
    return stored ? { pin: stored.place !== "over", kept } : undefined;
  }

  #chromeModel(): ChromeModel {
    const atoms = this.#atoms;
    return {
      host: this.#host,
      kind: this.#options.kind,
      registry: atoms.registry,
      state: atoms.stateAtom,
      shell: atoms.shellAtom,
      contributed: atoms.contributedAtom,
      document: atoms.documentAtom,
      outline: atoms.outlineAtom,
      labels: atoms.labelsAtom,
      listRoom: atoms.listRoomAtom,
      focusListOnDraw: atoms.focusListOnDrawAtom,
      contents: atoms.contents,
      listButtonPlace: this.#options.listButtonPlace,
      pageTheme: atoms.pageThemeAtom,
      passage: atoms.passageAtom,
      progress: atoms.progressAtom,
      results: atoms.resultsAtom,
      choices: atoms.choicesAtom,
      searchDisplay: atoms.searchDisplayAtom,
      recent: atoms.recentAtom,
      searchFocusAsked: atoms.searchFocusAskedAtom,
      hand: atoms.handAtom,
      nextTool: atoms.nextToolAtom,
      toolWords: atoms.toolWordsAtom,
      barPlace: atoms.barPlaceAtom,
      barPull: atoms.barPullAtom,
      tools: this.#tools,
      chosen: atoms.chosenAtom,
      justMade: atoms.justMadeAtom,
      widerSentence: atoms.widerSentenceAtom,
      allColorsFor: atoms.allColorsForAtom,
      copied: atoms.copiedAtom,
      steps: this.#steps,
      actions: {
        hasColumns: () => this.#navigation.columns.nearby(),
        set: (intent) => this.#set(intent),
        command: (command) => void this.#command(command),
        goToPage: (pageIndex, origin, key = false) =>
          this.#navigation.goToPlace({ pageIndex }, { origin, key }),
        stepPage: (direction) => void this.#navigation.step(direction),
        slideTo: (progress) => this.#progress.slideTo(progress),
        turnWheel: (event) => turnWheelOn(this.#chrome.scroller, event),
        bindProgressVariable: (element) => this.#progress.bindVariable(element),
        paperInView: () => this.#surroundings.paperInView(),
        clientLinesOf: (words) => this.#clientLinesOf(words),
        onPaperMove: (moved) => this.#onPaperMove(moved),
        keepOverBar: (bar, words) => this.#keepOverBar(bar, words),
        watchPage: (index, draw) => {
          const current = this.#pages.page(index);
          if (
            current?.rendered &&
            current.textLayer !== null &&
            current.textLayer.hidden === false
          )
            draw(current);
          return this.#emitter.on("page-rendered", ({ page }) => {
            if (page.pageIndex === index) draw(page);
          });
        },
        focusPaper: () => this.#focusWithoutRing(),
        goToDestination: (dest, key) => this.#goFromList(dest, key),
        openUrl: (url) => this.#host.openExternal(url),
        runAction: (action) => {
          this.#shell.send({ type: "go-from-list" });
          this.#navigation.runAction(action);
        },
        placeSections: () => this.#placeSections(),
        showSectionMenu: (node, at, items) =>
          this.#showSectionMenu(node, at, items),
        pageRatio: (pageIndex) => {
          const { width, height } = this.#pages.view(pageIndex)!.viewport;
          return width / height;
        },
        renderThumbnail: (pageIndex, canvas, options) =>
          this.#renderThumbnail(pageIndex, canvas, options),
        onEscape: (used) => {
          this.#escapes.push(used);
          return () => this.#escapes.splice(this.#escapes.indexOf(used), 1);
        },
        submitPassword: (password) => this.#lifetime.submitPassword(password),
        cancelPassword: () => this.#lifetime.cancelPassword(),
        loadAnyway: () => this.#lifetime.loadAnyway(),
        stepPassage: (by) => this.#navigation.stepPassage(by),
        send: (event) => this.#shell.send(event),
        ...this.#searchActions(),
        openAgain: () => this.#reload(),
        showMenu: (target, at) => this.#showMenu([target], at),
      },
    };
  }

  #searchActions(): SearchActions {
    const { registry, choicesAtom, recentAtom, searchDisplayAtom } =
      this.#atoms;
    return {
      openSearch: () => void this.#openSearch(this.#chosenWords()),
      searchFor: (words) => void this.#openSearch(words),
      chooseHit: (index, key) =>
        this.#navigation.jump({ origin: "result", key }, () =>
          this.#find.choose(index),
        ),
      stepHit: (by) => void this.#find.again(by === -1),
      goToRow: ({ pageIndex, rects }, key) => {
        this.#shell.send({ type: "use-result" });
        this.#navigation.goToPlace(
          {
            pageIndex,
            top: Math.max(...rects.map(([, , , top]) => top)),
            left: rects[0]?.[0] ?? 0,
          },
          { origin: "result", key },
        );
      },
      excerpt: (index) => {
        const { hits } = registry.get(this.#atoms.resultsAtom)!;
        const hit = hitAt(hits, index);
        return {
          pageIndex: hit.match.pageIndex,
          pieces: excerptOf(
            (pageIndex) => this.#viewer.pageText(pageIndex),
            hit,
            registry.get(searchDisplayAtom),
          ),
        };
      },
      setSearchDisplay: (display) => {
        const { allFolded } = registry.get(searchDisplayAtom);
        if (allFolded !== display.allFolded)
          this.#atoms.write(choicesAtom, NO_CHOICES);
        this.#atoms.write(searchDisplayAtom, display);
        writeSearchDisplay(this.#host, display);
      },
      clearRecent: () => {
        this.#atoms.write(recentAtom, []);
        this.#atoms.write(this.#atoms.searchFocusAskedAtom, true);
        this.#keepRecent([]);
      },
    };
  }

  #openSearch(words: string): boolean {
    this.#shell.send({ type: "press-search" });
    if (this.#shell.state.panel !== "search") return false;
    if (words !== "") this.#set({ find: { query: firstWords(words) } });
    const keyboardHidesMatches =
      words !== "" && this.#host.platform.touchScreen;
    if (!keyboardHidesMatches)
      this.#atoms.write(this.#atoms.searchFocusAskedAtom, true);
    return true;
  }

  #chosenNow(): Chosen | null {
    this.#nativeSelection?.settle();
    const chosen = this.#atoms.registry.get(this.#atoms.chosenAtom);
    return isChosen(chosen) ? chosen : null;
  }

  #chosenWords(): string {
    return (
      this.#chosenNow()?.selected.text ?? this.#windowSelection()?.text ?? ""
    );
  }

  #goToHit({ match }: Hit): void {
    this.#shell.send({ type: "use-result" });
    this.#navigation.leavePassage();
    const view = this.#pages.view(match.pageIndex);
    const isDrawn = view !== null && isPainted(view);
    this.#waitingForHit =
      !isDrawn && this.#navigation.columns.active ? match.pageIndex : null;
    this.#viewer.selectMatch(match, { scroll: !isDrawn });
    if (!isDrawn) return;
    const mark = view.div.querySelector(".textLayer .highlight.selected");
    if (mark) {
      this.#navigation.bringIntoView(
        this.#surroundings.paperInView(),
        mark,
        this.#root.querySelector("[data-zpr-part='search-panel']"),
      );
      this.#navigation.columns.target(match.pageIndex, mark);
    }
  }

  #placeInView(): Place {
    const place = this.#navigation.kept();
    const pageIndex = place?.pageIndex ?? 0;
    const page = this.#viewer.pageText(pageIndex);
    return {
      pageIndex,
      start: page && place ? offsetUnder(page, place.top) : 0,
    };
  }

  async #chapters(): Promise<readonly Chapter[]> {
    const held = this.#lifetime.current;
    if (!held) return [];
    const { registry, outlineAtom } = this.#atoms;
    const outline = await settleIn<ShownOutline>(
      held.scope,
      Effect.callback((resume) => {
        const now = registry.get(outlineAtom);
        if (now.kind !== "loading") {
          resume(Effect.succeed(now));
          return;
        }
        const stop = registry.subscribe(outlineAtom, (shown) => {
          stop();
          resume(Effect.succeed(shown));
        });
        return Effect.sync(stop);
      }),
      { interrupted: { kind: "none" } },
    );
    return this.#chaptersOf(outline);
  }

  #remember(query: string): void {
    const { registry, recentAtom } = this.#atoms;
    const recent = withRecent(registry.get(recentAtom), query);
    this.#atoms.write(recentAtom, recent);
    this.#keepRecent(recent);
  }

  #keepRecent(recent: readonly string[]): void {
    const held = this.#lifetime.current;
    if (held) writeRecent(this.#host, held.lease.document.fingerprint, recent);
  }

  #bindInput(): void {
    const { viewport, scroller, viewer } = this.#chrome;
    const { signal } = this.#viewer;
    limitTabToAnnotationsInView({
      root: this.#root,
      scroller,
      paperInView: () => this.#surroundings.paperInView(),
      signal,
    });
    keepFocusWhenLayerGoes({ viewer, signal });
    bindZoomInput({
      viewport,
      scroller,
      signal,
      enabled: () => this.#navigation.shown && !this.#disposed,
      now: () => performance.now(),
      scale: () => this.#navigation.scale(),
      zoom: (change) => this.#navigation.zoomBy(change),
      finishZoom: () => this.#viewer.pdfViewer.finishZoom(),
      pan: (dx, dy) => this.#navigation.pan(dx, dy),
      pinchStart: () => this.#touchSelection?.endGesture(),
    });
    bindFocusRing({ scroller, signal });
    scroller.addEventListener(
      "contextmenu",
      (event) => this.#contextMenu(event),
      { signal },
    );
    scroller.addEventListener(
      "pointerdown",
      (event) => this.#pointerDown(event),
      { signal },
    );
    scroller.addEventListener(
      "mousedown",
      (event) => {
        if (event.detail > 1 && this.#pressOnMark) event.preventDefault();
      },
      { signal },
    );
    scroller.addEventListener("keydown", (event) => this.#keyDown(event), {
      signal,
    });
    scroller.addEventListener(
      "copy",
      (event) => this.#replaceTextLayerCopy(event),
      {
        signal,
        capture: true,
      },
    );
    this.#root.addEventListener(
      "keydown",
      (event) => {
        if (event.defaultPrevented || !this.#steps.key(event)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      },
      { signal },
    );
    if (hasListIn(this.#options.kind))
      this.#root.addEventListener("keydown", (event) => this.#tabKey(event), {
        signal,
      });
  }

  #tabKey(event: KeyboardEvent): void {
    const { ctrlKey, metaKey, altKey, shiftKey } = event;
    if (ctrlKey || metaKey || altKey || shiftKey || composing(event)) return;
    if ((event.target as Element).closest(TEXT_ENTRY)) return;
    const tabs = listTabs(this.#atoms.contributed.get());
    const tab = tabAtKey(tabs, event.key);
    if (!tab) return;
    event.preventDefault();
    const { open, panel } = this.#atoms.state.get().sidebar;
    if (open && openTab(tabs, panel) === tab) {
      this.#focusWithoutRing();
      this.#set({ sidebar: { open: false } });
    } else {
      this.#atoms.write(this.#atoms.focusListOnDrawAtom, true);
      this.#set({ sidebar: { open: true, panel: tab.panel } });
    }
  }

  #leaveList(): boolean {
    const list = this.#root.querySelector("[data-zpr-part='sidebar']");
    if (!list?.contains(list.ownerDocument.activeElement)) return false;
    this.#focusWithoutRing();
    return true;
  }

  #goFromList(dest: string | readonly unknown[], key: boolean): void {
    if (this.#disposed) return;
    this.#shell.send({ type: "go-from-list" });
    void this.#navigation.goToDestination(dest, { origin: "contents", key });
  }

  #focusWithoutRing(): void {
    if (!this.#disposed) this.#chrome.viewer.focus({ preventScroll: true });
  }

  #windowSelection(): WindowSelection | null {
    const selection = this.#root.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
      return null;
    const range = selection.getRangeAt(0);
    if (!this.#chrome.scroller.contains(range.commonAncestorContainer))
      return null;
    const rawText = selection.toString();
    const text = cleanText(rawText);
    return text ? { text, rawText, range } : null;
  }

  #replaceTextLayerCopy(event: ClipboardEvent): void {
    if (!(event.target as Element).closest(".textLayer")) return;
    event.stopPropagation();
    const text = this.#chosenWords();
    if (text === "" || !event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
  }

  get #feeder(): SelectionFeeder {
    return (this.#touchSelection ?? this.#nativeSelection)!;
  }

  #makeTouchSelection(): ReaderSelection {
    this.#root.toggleAttribute("data-zpr-own-selection", true);
    return new ReaderSelection({
      host: this.#host,
      viewer: this.#viewer,
      pages: this.#pages,
      scroller: this.#chrome.scroller,
      viewerEl: this.#chrome.viewer,
      held: () => this.#lifetime.current,
      annotationAt: (view, point) => this.#annotations.at(view, point),
      setChosen: (chosen) => this.#setChosen(chosen),
      tapChosen: () => void this.#shell.send({ type: "tap-chosen-words" }),
      openContextMenu: (event) => this.#contextMenu(event),
    });
  }

  #setChosen(chosen: ChosenState): void {
    this.#atoms.write(this.#atoms.chosenAtom, chosen);
    this.#atoms.write(this.#atoms.widerSentenceAtom, null);
    if (isChosen(chosen) && chosen.span) this.#findSentence(chosen);
    if (chosen === null) this.#shell.send({ type: "words-go" });
    else if (chosen !== "adjusting") this.#shell.send({ type: "choose-words" });
  }

  #findSentence(chosen: PlacedWords): void {
    const held = this.#lifetime.current;
    if (!held) return;
    const { chosenAtom, widerSentenceAtom, registry } = this.#atoms;
    const { chars } = held;
    const [{ pageIndex }] = orderedEnds(chosen.span);
    const find = () => {
      if (registry.get(chosenAtom) === chosen)
        this.#atoms.write(
          widerSentenceAtom,
          sentenceOfPart(chosen.span, (at) => chars.get(at)),
        );
    };
    const missing = pageAndNeighbors(pageIndex, held).filter(
      (at) => !chars.get(at),
    );
    if (missing.length === 0) {
      find();
      return;
    }
    const loads = Promise.allSettled(missing.map((at) => chars.load(at)));
    forkIn(
      held.scope,
      reportFailure(
        Effect.promise(() => loads).pipe(Effect.map(find)),
        (error) => this.#host.report(error, { phase: "text-selection" }),
      ),
    );
  }

  #clientLinesOf({ pages }: SelectedText): readonly Sides[] {
    return pages.flatMap(({ pageIndex, rects }) => {
      const view = this.#pages.view(pageIndex);
      return view ? rects.map((rect) => clientBox(view, rect)) : [];
    });
  }

  #onPaperMove(moved: () => void): () => void {
    const { scroller, viewer } = this.#chrome;
    const { ResizeObserver } = scroller.ownerDocument.defaultView!;
    const observer = new ResizeObserver(moved);
    observer.observe(scroller);
    observer.observe(viewer);
    scroller.addEventListener("scroll", moved, { passive: true });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("scroll", moved);
    };
  }

  #keepOverBar(
    bar: Element,
    words: Parameters<ChromeModel["actions"]["keepOverBar"]>[1],
  ): () => void {
    const { scroller, viewer } = this.#chrome;
    const { ResizeObserver } = scroller.ownerDocument.defaultView!;
    let roomAfterLastPage = 0;
    const observer = new ResizeObserver(() => {
      const { lines, handleReach } = words();
      const hidden = scrollToUncoverWords(lines, {
        free: this.#surroundings.paperInView(),
        bar: bar.getBoundingClientRect(),
        handleReach,
      });
      if (hidden === 0) return;
      const by = hidden / clientFrame(scroller).scale;
      const { scrollHeight, clientHeight, scrollTop } = scroller;
      const missing = by - (scrollHeight - clientHeight - scrollTop);
      if (missing > 0) {
        roomAfterLastPage += missing;
        viewer.style.setProperty(ROOM_AFTER_PAGES, `${roomAfterLastPage}px`);
      }
      this.#navigation.scrollDown(by);
    });
    observer.observe(bar);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      viewer.style.removeProperty(ROOM_AFTER_PAGES);
    };
  }

  async #chosenTarget(
    held: Held,
    view: PageView,
  ): Promise<ContextTarget | null> {
    const chosen = this.#chosenNow();
    const shown = this.#windowSelection();
    if (shown) {
      const text = chosen?.selected.text ?? shown.text;
      return this.#shownTarget(held, view, { ...shown, text });
    }
    return chosen?.span ? this.#targetOf(held, chosen) : null;
  }

  #targetOf(held: Held, words: PlacedWords): Promise<ContextTarget> {
    return wordsTarget(words, {
      held,
      host: this.#host,
      view: (pageIndex) => this.#viewer.pageView(pageIndex),
    });
  }

  #openWordsMenu(
    words: PlacedWords,
    at: HTMLElement,
    first: readonly MenuItem[],
  ): void {
    const held = this.#lifetime.current;
    if (!held) return;
    forkIn(
      held.scope,
      reportFailure(
        Effect.promise(() => this.#targetOf(held, words)).pipe(
          Effect.map((target) =>
            this.#showMenu([target], at, { first, without: "copy" }),
          ),
        ),
        (error) => this.#host.report(error, { phase: "menu" }),
      ),
    );
  }

  #pointerDown(event: PointerEvent): void {
    if (event.button !== 0 || event.ctrlKey) return;
    const target = event.target as Element | null;
    if (target?.closest(OWN_PRESS)) {
      this.#shell.send({ type: "tap-control" });
      return;
    }
    if (this.#pressOnMark && isPressedAgain(this.#pressOnMark, event)) return;
    const { clientX, clientY, pointerType } = event;
    const view = this.#pageAt(target);
    const point = view && pagePoint(view, clientX, clientY);
    this.#pressOnMark =
      view && point && this.#annotations.isTextMarkAt(view, point)
        ? event
        : null;
    this.#shell.send({ type: "close-card" });
    this.#navigation.clearHighlight();
    this.#press?.abort();
    const press = new AbortController();
    this.#press = press;
    const document = this.#root.ownerDocument;
    const { signal } = press;
    const up = (released: PointerEvent) => {
      press.abort();
      if (
        this.#touchSelection?.pressTaken ||
        event.defaultPrevented ||
        Math.hypot(released.clientX - clientX, released.clientY - clientY) >
          CLICK_SLOP
      ) {
        this.#pressOnMark = null;
        return;
      }
      if (point) this.#tap(target, point, pointerType === "touch");
      else if (this.#shell.state.back) this.#tapPaper(pointerType === "touch");
    };
    document.addEventListener("pointerup", up, { capture: true, signal });
    const cancel = () => {
      press.abort();
      this.#pressOnMark = null;
    };
    document.addEventListener("pointercancel", cancel, {
      capture: true,
      signal,
    });
  }

  #pageAt(target: Element | null): PageView | null {
    const div = target?.closest<HTMLElement>(".page[data-page-number]");
    if (!div || !this.#chrome.scroller.contains(div)) return null;
    const pageIndex = Number(div.dataset.pageNumber) - 1;
    return Number.isInteger(pageIndex) ? this.#pages.view(pageIndex) : null;
  }

  #tap(
    target: Element | null,
    point: readonly [number, number],
    touch: boolean,
  ): void {
    const held = this.#lifetime.current;
    const view = this.#pageAt(target);
    if (!held || !view) {
      this.#tapPaper(touch);
      return;
    }
    const focused = view.div.ownerDocument.activeElement;
    const flow = Effect.gen({ self: this }, function* () {
      const annotation = yield* Effect.promise(() =>
        this.#annotations.at(view, point),
      );
      if (!annotation) return this.#tapPaper(touch);
      const opener = view.div.querySelector<HTMLElement>(
        `.annotationLayer > section[data-annotation-id="${CSS.escape(annotation.id)}"]`,
      );
      yield* this.#openCard(held, { view, annotation, opener, focused });
    });
    this.#forkCard(held, flow);
  }

  #keyDown(event: KeyboardEvent): void {
    const { key, altKey, ctrlKey, metaKey, shiftKey } = event;
    if (key !== "Enter" && key !== " ") return;
    if (altKey || ctrlKey || metaKey || shiftKey) return;
    const target = event.target as HTMLElement;
    if (!target.matches(".annotationLayer > section")) return;
    const held = this.#lifetime.current;
    const view = this.#pageAt(target);
    if (!held || !view) return;
    event.preventDefault();
    this.#shell.send({ type: "close-card" });
    const flow = Effect.gen({ self: this }, function* () {
      const annotations = yield* Effect.promise(() =>
        this.#annotations.of(view),
      );
      const annotation = annotations.find(
        ({ id }) => id === target.dataset.annotationId,
      );
      if (annotation)
        yield* this.#openCard(held, {
          view,
          annotation,
          opener: target,
          focused: target,
        });
    });
    this.#forkCard(held, flow);
  }

  #forkCard(held: Held, flow: Effect.Effect<void>): void {
    forkIn(
      held.scope,
      reportFailure(flow, (error) =>
        this.#host.report(error, { phase: "popup" }),
      ),
    );
  }

  #openCard(
    held: Held,
    card: {
      readonly view: PageView;
      readonly annotation: PdfAnnotation;
      readonly opener: HTMLElement | null;
      readonly focused: Element | null;
    },
  ): Effect.Effect<void> {
    const { view, annotation, opener } = card;
    return Effect.gen({ self: this }, function* () {
      if (
        annotation.subtype === "Widget" ||
        annotation.subtype === "Link" ||
        this.#popup?.id === annotation.id
      ) {
        return;
      }
      const pageIndex = view.id - 1;
      const page = this.#pages.page(pageIndex);
      if (!page) return;
      const quote = yield* Effect.promise(() =>
        annotatedText(held.lease.document, pageIndex, annotation),
      );
      const contents = (annotation.contentsObj?.str ?? "").replaceAll(
        /\r\n?/g,
        "\n",
      );
      const link = yield* Effect.promise(() =>
        this.#annotationLink(held, pageIndex, annotation),
      );
      const alias = pageAlias(this.#menuSource(), pageIndex + 1);
      const copyText = () =>
        quoteText(quote, this.#host.link(link(), alias), contents);
      this.#shell.send({ type: "tap-mark" });
      if (this.#shell.state.surface !== "card") return;
      this.#closePopup();
      const popup = showPopup(page.layer("zpr-annotation-popup"), {
        model: this.#model,
        scroller: this.#chrome.scroller,
        free: () => this.#surroundings.paperInView(),
        content: {
          id: annotation.id,
          label: this.#host.t("pdf_reader_annotation_type", {
            type: annotation.subtype,
          }),
          contents,
          title: annotation.titleObj?.str ?? "",
          date: annotationDate(annotation, this.#host),
          copyText,
        },
        box: page.toBox([
          annotation.rect[0] ?? 0,
          annotation.rect[1] ?? 0,
          annotation.rect[2] ?? 0,
          annotation.rect[3] ?? 0,
        ]),
      });
      this.#popup = { id: annotation.id, pageIndex, view: popup, opener };
      if (popup.element.ownerDocument.activeElement === card.focused) {
        popup.element.tabIndex = -1;
        popup.element.focus({ preventScroll: true });
      }
    });
  }

  #closePopup(): void {
    const popup = this.#popup;
    this.#popup = null;
    if (!popup) return;
    const { view, opener } = popup;
    const { activeElement } = view.element.ownerDocument;
    // pdf.js takes the card out of the page when it draws the page again, such as after a zoom, and `keepFocusWhenLayerGoes` gives the focus to the viewer.
    if (
      activeElement === this.#chrome.viewer ||
      view.element.contains(activeElement)
    )
      opener?.focus({ preventScroll: true });
    view[Symbol.dispose]();
  }

  get #canFold(): boolean {
    return this.#options.kind === "view" && this.#host.platform.touchScreen;
  }

  #tapPaper(touch: boolean): void {
    const { state } = this.#shell;
    if (
      state.surface !== "strip" &&
      (state.back || !isAtRest(state) || this.#canFold)
    )
      this.#shell.send({ type: "tap-paper", touch });
  }

  #shellStepped(): void {
    if (this.#shell.state.tool === "off") this.#tools.tell(null);
    if (this.#shell.state.surface !== "card") this.#closePopup();
    this.#steps.shellStepped();
    this.#surroundings.stepped();
    this.#navigation.shellStepped();
    this.#find.shellStepped();
    this.#follow();
  }

  #menuSource() {
    return {
      host: this.#host,
      name: this.#options.source.name,
      pageLabels: this.#lifetime.current?.labels ?? null,
    };
  }

  #contextMenu(event: MouseEvent): void {
    if (this.#touchSelection?.takeContextMenu(event)) {
      event.preventDefault();
      return;
    }
    const target = event.target as Element | null;
    const view = this.#pageAt(target);
    const held = this.#lifetime.current;
    if (!view || !held) return;
    event.preventDefault();
    this.#shell.send({ type: "close-card" });
    this.#navigation.clearHighlight();
    const pageIndex = view.id - 1;
    const targets: ContextTarget[] = [];
    const textTarget = this.#chosenTarget(held, view);
    const { clientX, clientY } = event;
    const point = pagePoint(view, clientX, clientY);
    const flow = Effect.gen({ self: this }, function* () {
      const [text, annotation] = yield* Effect.promise(() =>
        Promise.all([textTarget, this.#annotations.at(view, point)]),
      );
      if (text) targets.push(text);
      let quote: string | null = null;
      if (annotation && annotation.subtype !== "Widget") {
        const [link, annotated] = yield* Effect.promise(() =>
          Promise.all([
            this.#annotationLink(held, pageIndex, annotation),
            annotatedText(held.lease.document, pageIndex, annotation),
          ]),
        );
        const { id } = annotation;
        targets.push({ kind: "pdf-annotation", pageIndex, id, link });
        quote = annotated;
      }
      if (targets.length === 0) {
        targets.push({ kind: "page", pageIndex, point });
      }
      this.#showMenu(targets, event, { quote });
    });
    forkIn(
      held.scope,
      reportFailure(flow, (error) =>
        this.#host.report(error, { phase: "menu" }),
      ),
    );
  }

  async #shownTarget(
    held: Held,
    view: PageView,
    selected: WindowSelection,
  ): Promise<ContextTarget> {
    const { rawText, range } = selected;
    const layers = selectedLayers(this.#pages.rendered(), range);
    const pageIndex = layers[0]?.pageIndex ?? view.id - 1;
    const quoted = await quotedLayers(held, rawText, layers);
    const position = this.#host.linksPosition
      ? await this.#indexedSelection(held, view, range)
      : null;
    return {
      kind: "text",
      text: selected.text,
      pageIndex,
      link: placeLink(pageIndex, quoted, position),
    };
  }

  async #indexedSelection(
    held: Held,
    view: PageView,
    range: Range,
  ): Promise<string | null> {
    const indexes = selectionRange(view, range);
    const mapped = indexes && (await held.links.linkRange(view, indexes));
    return mapped && `selection=${mapped.join(",")}`;
  }

  async #annotationLink(
    held: Held,
    pageIndex: number,
    { id, quadPoints }: PdfAnnotation,
  ): Promise<PlaceLink> {
    const quoted = quadPoints
      ? await quotedRects(held, pageIndex, quadBoxes(quadPoints))
      : null;
    const position = this.#host.linksPosition ? `annotation=${id}` : null;
    return placeLink(pageIndex, quoted, position);
  }

  #showMenu(
    targets: readonly ContextTarget[],
    at: MouseEvent | HTMLElement,
    {
      quote = null,
      first = [],
      without,
    }: {
      readonly quote?: string | null;
      readonly first?: readonly MenuItem[];
      readonly without?: string;
    } = {},
  ): void {
    if (this.#disposed) return;
    const source = this.#menuSource();
    const items = [...first];
    for (const target of targets) {
      items.push(
        ...builtInItems(source, target, quote).filter(
          ({ id }) => id !== without,
        ),
      );
    }
    for (const target of targets) {
      items.push(...this.#extensions.contextMenu(target));
    }
    if (items.length > 0) this.#host.menu(at, items);
  }

  #placeSections(): void {
    const { registry, contents } = this.#atoms;
    const held = this.#lifetime.current;
    const { sections } = registry.get(contents.shown);
    if (!held || sections === this.#placedSections) return;
    this.#placedSections = sections;
    const places = Effect.forEach(
      sections,
      ({ node: { dest } }) =>
        Effect.promise(async () => {
          if (dest === null || dest === "") return null;
          const at = await this.#navigation.destination(dest);
          return at && placeOf(at.pageIndex, at.explicit);
        }),
      { concurrency: 16 },
    );
    forkIn(
      held.scope,
      places.pipe(
        Effect.map((found) => {
          const shown = registry.get(contents.shown);
          this.#atoms.write(contents.shown, {
            ...shown,
            sections,
            places: found,
          });
        }),
      ),
    );
  }

  async #showSectionMenu(
    node: OutlineNode | null,
    at: MouseEvent | HTMLElement,
    items: readonly MenuItem[],
  ): Promise<void> {
    const dest = node?.dest ?? "";
    const subpath = dest === "" ? null : await this.#sectionSubpath(dest);
    const targets: ContextTarget[] =
      node && subpath !== null
        ? [{ kind: "outline", title: node.title, subpath }]
        : [];
    this.#showMenu(targets, at, { first: items });
  }

  async #sectionSubpath(
    dest: string | readonly unknown[],
  ): Promise<string | null> {
    const resolved = await this.#navigation.destination(dest);
    if (!resolved) return null;
    const { explicit, pageIndex } = resolved;
    let subpath = `page=${pageIndex + 1}`;
    const [, kind, left, top, zoom] = explicit as [
      unknown,
      { readonly name?: string } | undefined,
      number | null,
      number | null,
      number | null,
    ];
    if (kind?.name === "XYZ" && explicit.length === 5 && left !== null) {
      const parts = [left];
      if (top !== null) {
        parts.push(top);
        if (zoom !== null) parts.push(zoom);
      }
      subpath += `&offset=${parts.join(",")}`;
    }
    return `#${subpath}`;
  }

  #renderThumbnail(
    pageIndex: number,
    canvas: HTMLCanvasElement,
    options: { readonly signal: AbortSignal; readonly theme: PageTheme },
  ): Promise<ThumbnailPage | null> {
    const { signal, theme } = options;
    const held = this.#lifetime.current;
    if (!held) return Promise.resolve(null);
    const render = Effect.gen({ self: this }, function* () {
      const page = yield* Effect.promise(() =>
        held.lease.document.page(pageIndex),
      );
      if (!page) return null;
      const natural = page.getViewport({ scale: 1 });
      const window = canvas.ownerDocument.defaultView;
      const ratio = window?.devicePixelRatio ?? 1;
      const width = Number.parseFloat(
        window?.getComputedStyle(canvas).width ?? "",
      );
      const viewport = page.getViewport({
        scale: (width * ratio) / natural.width,
      });
      const drawn = canvas.ownerDocument.createElement("canvas");
      drawn.width = Math.round(viewport.width);
      drawn.height = Math.round(viewport.height);
      const { background, invert } = theme;
      yield* renderPage(page, {
        canvas: drawn,
        viewport,
        invert,
        ...(background === null ? {} : { background }),
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            const view = this.#pages.view(pageIndex);
            if (!view || !hasStarted(view)) page.cleanup();
          }),
        ),
      );
      canvas.width = drawn.width;
      canvas.height = drawn.height;
      canvas.getContext("2d")!.drawImage(drawn, 0, 0);
      drawn.width = 0;
      return {
        aspectRatio: natural.width / natural.height,
        toBox: (rect: PdfRect) => boxIn(natural, rect),
      };
    });
    return joinIn(held.scope, this.#drawing.withPermit(render), { signal });
  }

  #observeResize(): void {
    this.#resize?.disconnect();
    const Observer = this.#root.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer) return;
    this.#pane = "";
    this.#paneWidth = this.#root.clientWidth;
    this.#paperWidth = this.#chrome.scroller.offsetWidth;
    this.#resize = new Observer(() => this.#followPane());
    // Not the border box: the shell takes room at an edge by the padding, which changes only the content box.
    this.#resize.observe(this.#chrome.scroller);
  }

  #followPane(): void {
    const { scroller } = this.#chrome;
    const { padding } = getComputedStyle(scroller);
    const keyboardOpen = this.#host.lowerEdge.get().keyboard > 0;
    const pane = `${scroller.offsetWidth} ${scroller.offsetHeight} ${padding} ${keyboardOpen}`;
    // The fit itself can show or hide a scrollbar, which changes the content box too.
    if (pane === this.#pane) return;
    this.#pane = pane;
    const byList =
      this.#paneWidth === this.#root.clientWidth &&
      this.#paperWidth !== scroller.offsetWidth;
    this.#paneWidth = this.#root.clientWidth;
    this.#paperWidth = scroller.offsetWidth;
    this.#navigation.resized({
      fit: !keyboardOpen,
      paper: byList ? this.#surroundings.paperInView() : null,
    });
    this.#seeContents();
    this.#popup?.view.place();
  }

  #show(held: Held, kept: ReaderPlace | null): Promise<void> {
    const { document } = held.lease;
    const { pdfViewer } = this.#viewer;
    pdfViewer.setPageLabels(held.labels ? [...held.labels] : null);
    this.#atoms.update((state) =>
      opened(state, {
        pageCount: document.proxy.numPages,
        labels: held.labels,
      }),
    );
    this.#atoms.write(this.#atoms.labelsAtom, held.labels);
    this.#atoms.write(
      this.#atoms.recentAtom,
      readRecent(this.#host, document.fingerprint),
    );
    this.#atoms.setDocument(document);
    this.#loadOutline(held);
    this.#emitter.emit("document", { document });
    if (this.#lifetime.current !== held) return Promise.resolve();
    return this.#navigation.begin(held, kept);
  }

  #loadOutline(held: Held): void {
    const load = Effect.promise(() =>
      held.headless.proxy.getOutline().catch(() => null),
    ).pipe(
      Effect.map((items: readonly RawOutline[] | null) =>
        items === null ? null : outlineOf(items),
      ),
      Effect.flatMap((file) =>
        Effect.sync(() => this.#atoms.setOutline({ file })),
      ),
    );
    forkIn(held.scope, load);
  }

  #closing(): void {
    this.#navigation.closing();
    this.#progress.stop();
    this.#shell.send({ type: "card-goes" });
    this.#annotations.clear();
    this.#feeder.clear();
    this.#find.reset();
    this.#atoms.setOutline(unreadOutline);
    this.#atoms.write(this.#atoms.labelsAtom, null);
    const { query, seen } = this.#atoms.contents;
    this.#placedSections = null;
    this.#atoms.write(seen, null);
    this.#atoms.write(query, "");
  }

  #reload(): void {
    if (this.#disposed) return;
    this.#lifetime.reload(this.#navigation.kept());
  }

  #seeContents(): void {
    if (!this.#navigation.shown) return;
    const paper = this.#surroundings.paperInView();
    const page = this.#viewer
      .visiblePages()
      .find(({ div }) => div.getBoundingClientRect().bottom > paper.top);
    if (!page) return;
    const { localY } = clientFrame(page.div);
    const pageIndex = page.id - 1;
    const next = this.#pages.view(pageIndex + 1)?.viewport;
    const { top } = pointAt(
      pageIndex,
      { viewport: page.viewport, loaded: page.pdfPage !== null },
      { left: 0, top: localY(paper.top) },
    );
    this.#atoms.write(this.#atoms.contents.seen, {
      pageIndex,
      top,
      height: (localY(paper.bottom) - localY(paper.top)) / page.viewport.scale,
      nextPageHeight: next ? next.height / next.scale : null,
    });
  }

  #keep(): void {
    const held = this.#lifetime.current;
    const place = this.#navigation.kept();
    if (!held || !place || this.#options.kind !== "view") return;
    const { pageIndex, left, top } = place;
    writePosition(this.#host, {
      fingerprint: held.lease.document.fingerprint,
      pageIndex,
      left,
      top,
      spread: this.#atoms.state.get().spread,
      ...(place.zoom === "column" ? { zoom: "column" } : {}),
    });
  }

  #rendered(page: ReaderPage): void {
    this.#navigation.rendered(page);
    if (this.#waitingForHit === page.pageIndex) {
      this.#waitingForHit = null;
      const mark = page.textLayer?.querySelector(".highlight.selected");
      if (mark) this.#navigation.columns.target(page.pageIndex, mark);
    }
    this.#touchSelection?.draw();
    if (this.#popup?.pageIndex === page.pageIndex) this.#popup.view.place();
    this.#extensions.drawPage(page);
    this.#emitter.emit("page-rendered", { page });
    if (this.#options.kind !== "static") this.#progress.start();
    this.#lifetime.rendered(page);
  }

  #set(intent: ReaderIntent): void {
    if (this.#disposed) return;
    const zoom =
      typeof intent.zoom === "number" ? clampZoom(intent.zoom) : intent.zoom;
    const { find, sidebar } = this.#atoms.state.get();
    this.#atoms.update((state) =>
      intended(state, zoom === undefined ? intent : { ...intent, zoom }),
    );
    if (intent.themed !== undefined) writeThemed(this.#host, intent.themed);
    if (intent.showPageLabels !== undefined)
      writePageLabels(this.#host, intent.showPageLabels);
    if ((intent.find?.open ?? find.open) !== find.open)
      this.#shell.send({ type: find.open ? "close-panel" : "press-search" });
    if ((intent.sidebar?.open ?? sidebar.open) !== sidebar.open)
      this.#shell.send({ type: sidebar.open ? "close-list" : "open-list" });
    if (intent.sidebar?.place === "over")
      this.#shell.send({ type: "unpin-list" });
    if (intent.sidebar?.place === "beside") {
      this.#surroundings.measure();
      this.#shell.send({ type: "pin-list" });
    }
    this.#follow();
    this.#navigation.set({ spread: intent.spread, zoom });
  }

  #follow(): void {
    const before = this.#followed;
    this.#followed = this.#atoms.state.get();
    this.#changed(before, this.#followed);
  }

  #changed(before: ReaderState, after: ReaderState): void {
    const host = this.#host;
    if (before.find !== after.find) {
      this.#find.changed(before.find, after.find);
      if (!sameFindOptions(before.find, after.find)) {
        writeFindOptions(host, after.find);
      }
    }
    const { kept } = this.#shell.state;
    if (before.sidebar !== after.sidebar || kept !== this.#listKept) {
      this.#listKept = kept;
      if (this.#options.kind === "view")
        writeSidebar(host, { ...after.sidebar, kept });
      if (
        before.sidebar.width !== after.sidebar.width ||
        before.sidebar.place !== after.sidebar.place
      )
        this.#surroundings.measure();
    }
    if (before.themed !== after.themed) this.#themeChanged();
    if (before.spread !== after.spread && this.#navigation.shown) this.#keep();
  }

  #applyTheme(): boolean {
    const paper = readPaper(this.#root);
    const themed = readThemed(this.#host, paper.invert);
    this.#atoms.update((state) => intended(state, { themed }));
    this.#root.classList.toggle("mod-themed", themed);
    const next = themed ? paper : plainPage;
    this.#root.toggleAttribute("data-zpr-inverted", next.invert);
    const { registry, pageThemeAtom } = this.#atoms;
    if (samePageTheme(next, registry.get(pageThemeAtom))) return false;
    this.#viewer.paint(next);
    this.#atoms.write(pageThemeAtom, next);
    return true;
  }

  #themeChanged(): void {
    if (this.#disposed) return;
    if (this.#applyTheme()) void this.#redraw();
  }

  #command(command: ReaderCommand): boolean {
    if (this.#disposed) return false;
    switch (command) {
      case "zoom-in":
      case "zoom-out": {
        if (!this.#navigation.shown) return false;
        const { scale } = this.#atoms.state.get();
        const next = stepped(scale, command === "zoom-in" ? 1 : -1);
        if (next === scale) return false;
        this.#set({ zoom: next });
        return true;
      }
      case "next-page":
        return this.#navigation.step("next");
      case "next-column":
      case "previous-column":
        return this.#navigation.columns.step(
          command === "next-column" ? 1 : -1,
        );
      case "previous-page":
        return this.#navigation.step("previous");
      case "escape":
        return (
          this.#tools.cancelPull() ||
          this.#escapes.toReversed().some((used) => used()) ||
          this.#shell.send({ type: "escape" }) ||
          this.#leaveList() ||
          this.#navigation.clearHighlight()
        );
      case "find":
        return this.#openSearch(this.#chosenWords());
      case "find-next":
      case "find-previous":
        return this.#find.again(command === "find-previous");
      case "take-tool-1":
      case "take-tool-2":
      case "take-tool-3":
      case "take-tool-4":
      case "take-tool-5":
      case "take-tool-6":
        return this.#tools.takeAt(
          Number(command.slice("take-tool-".length)) - 1,
        );
    }
  }

  async #redraw(pageIndex?: number): Promise<void> {
    if (this.#disposed || !this.#navigation.shown) return;
    const visible = new Set(this.#viewer.visiblePages());
    const views =
      pageIndex === undefined
        ? Array.from({ length: this.#viewer.pageCount() }, (_, index) =>
            this.#viewer.pageView(index),
          ).filter(
            (view): view is PageView => view !== null && hasStarted(view),
          )
        : [this.#pages.view(pageIndex)].filter(
            (view): view is PageView => view?.pdfPage != null,
          );
    const waits: Promise<unknown>[] = [];
    for (const view of views) {
      view.reset();
      if (pageIndex !== undefined || visible.has(view)) {
        waits.push(this.#lifetime.whenRendered(view.id - 1));
      }
    }
    if (pageIndex !== undefined && views[0]) this.#viewer.renderView(views[0]);
    else this.#viewer.pdfViewer.update();
    await Promise.all(waits);
  }

  #windowMigrated(): void {
    const window = this.#root.ownerDocument.defaultView;
    // Obsidian also tells of the move of a view that was in its new window before the reader opened.
    if (this.#disposed || window === this.#window) return;
    this.#window = window;
    this.#shell.send({ type: "go-behind" });
    this.#observeResize();
    this.#surroundings.connect();
    this.#nativeSelection?.connect();
    this.#contributions.windowMigrated();
    this.#reload();
    if (window) this.#emitter.emit("window-migrated", { window });
  }

  #dispose(): void {
    if (this.#disposed) return;
    this.#navigation.takeScroll();
    this.#extensions[Symbol.dispose]();
    this.#ownFence.end();
    this.#contributions[Symbol.dispose]();
    this.#disposed = true;
    this.#press?.abort();
    this.#stopWatch();
    this.#stopTheme();
    for (const stop of this.#stopSearchSources) stop();
    this.#resize?.disconnect();
    this.#progress[Symbol.dispose]();
    this.#surroundings[Symbol.dispose]();
    this.#steps[Symbol.dispose]();
    this.#feeder[Symbol.dispose]();
    this.#chrome[Symbol.dispose]();
    this.#lifetime.dispose();
    this.#shell[Symbol.dispose]();
    this.#viewer[Symbol.dispose]();
    this.#emitter.close();
    this.#root.remove();
    this.#atoms[Symbol.dispose]();
  }

  #makeHandle(): PdfReader {
    return {
      kind: this.#options.kind,
      root: this.#root,
      container: this.#chrome.scroller,
      state: this.#atoms.state,
      document: this.#atoms.document,
      textSelection: {
        get: () => this.#atoms.selected.get(),
        subscribe: (listener) => this.#atoms.selected.subscribe(listener),
        clear: () => void this.#feeder.clear(),
        choosePage: (pageIndex) => this.#feeder.choosePage(pageIndex),
      },
      contributed: this.#atoms.contributed,
      whenReady: () => this.#lifetime.whenReady(),
      settled: () => this.#lifetime.settled(),
      pageAt: (pageIndex) =>
        this.#disposed ? null : this.#pages.page(pageIndex),
      renderedPages: () => (this.#disposed ? [] : this.#pages.rendered()),
      whenRendered: (pageIndex) => this.#lifetime.whenRendered(pageIndex),
      navigate: (target, by) =>
        this.#disposed
          ? Promise.resolve("no-document")
          : this.#navigation.navigate(target, by),
      scrollBy: (pixels) => {
        if (!this.#disposed) this.#navigation.scrollBy(pixels);
      },
      paperInView: () => this.#surroundings.paperInView(),
      offerOutline: (outline) => {
        if (!this.#lifetime.current) return;
        this.#atoms.setOutline({ offered: outline && offeredNodes(outline) });
      },
      contribute: this.#contributions.by(this.#ownFence),
      set: (intent) => this.#set(intent),
      command: (command) => this.#command(command),
      displayRows: () =>
        displayRows({
          state: this.#atoms.state.get(),
          form: this.#shell.state.form,
          settings: this.#atoms.contributed.get()["display-settings"],
          host: this.#host,
          set: (intent) => this.#set(intent),
        }),
      redraw: (pageIndex) => this.#redraw(pageIndex),
      position: () => {
        if (this.#disposed || !this.#lifetime.hadReady) return null;
        const { pageIndex } = this.#atoms.state.get();
        return {
          pageIndex,
          subpath: `#page=${pageIndex + 1}`,
          place: this.#navigation.kept(),
        };
      },
      focus: () => this.#focusWithoutRing(),
      windowMigrated: () => this.#windowMigrated(),
      on: (event, listener) => this.#emitter.on(event, listener),
      [Symbol.dispose]: () => this.#dispose(),
    };
  }
}

export function mountExtensible<H>(
  element: HTMLElement,
  options: MountOptions<H>,
): ExtensibleReader<H> {
  const reader = new Reader(element, options);
  return { reader: reader.handle, extensions: reader.live };
}

export function mountReader<H>(
  element: HTMLElement,
  options: MountOptions<H>,
): PdfReader {
  return mountExtensible(element, options).reader;
}
