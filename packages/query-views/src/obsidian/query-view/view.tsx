import type { ItemRowGestures } from "#core/query-view/item-rows.ts";
import type { OnDeviceFiles } from "#core/query-view/on-device.ts";
import type {
  QueryFile,
  QueryFileDataset,
  QueryFileProblem,
  QueryFileSort,
  QueryFileView,
} from "#core/query-view/query-file.ts";
import type { TypedSearch } from "#core/query-view/typed-search.ts";
import type { SearchReading } from "#core/search-input/field.ts";
import type { QueryHandle } from "#obsidian/item-query/handle.ts";
import type { ItemQueryError } from "#obsidian/item-query/service.ts";
import type { QueryCardFocus } from "#obsidian/query-view/card-focus.ts";
import type { ContextSource } from "#obsidian/query-view/context-hint.ts";
import type { LibraryRead } from "#obsidian/query-view/reader-failure.ts";
import type { ViewPlan } from "#obsidian/query-view/view-plan/view-plan.ts";
import type {
  QueryViewOutcome,
  QueryViewRow,
} from "#worker/item-query/query-view.ts";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";
import type { Scope } from "obsidian";
import { Component } from "obsidian";
import type { ComponentType } from "react";
import { useLayoutEffect, useMemo, useState } from "react";

import {
  CardDisplayContext,
  CardFooterContext,
} from "@zotlit/annotations/core/annot-view/card-display.ts";
import type { CardDisplay } from "@zotlit/annotations/core/annot-view/card-display.ts";
import { AnnotList } from "@zotlit/annotations/obsidian/annot-view/AnnotView.tsx";
import { AnnotationsLayout } from "@zotlit/annotations/obsidian/annot-view/layout.tsx";
import type {
  AnnotationsLayoutDeps,
  AnnotationsLayoutHost,
} from "@zotlit/annotations/obsidian/annot-view/layout.tsx";
import { useAnnotStore } from "@zotlit/annotations/obsidian/annot-view/store.ts";
import type { AnnotState } from "@zotlit/annotations/obsidian/annot-view/store.ts";
import type { HistorySurface } from "@zotlit/annotations/obsidian/annotation-repository/actions.ts";
import type { HistoryDirection } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { viewTargetOpener } from "@zotlit/annotations/obsidian/attachment-open/view-opener.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import type { NameDictionary, QueryContext } from "@zotlit/item-query";
import { Notice } from "@zotlit/obsidian-kit/components/notice.tsx";
import {
  PaneMessage,
  PaneState,
} from "@zotlit/obsidian-kit/components/pane-state.tsx";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { reportOutcome } from "@zotlit/obsidian-kit/notifier.ts";
import type { NoticeMessage } from "@zotlit/obsidian-kit/notifier.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import {
  correctionsText,
  readerDiagnostic,
  readerText,
} from "@zotlit/obsidian-kit/reader-diagnostic.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import { ViewRegistryProvider } from "@zotlit/obsidian-kit/view-atoms.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import type { ViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { SubscriptionRuntime } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import {
  libraryScopeRevisionAtom,
  libraryScopeStateAtom,
} from "@zotlit/plugin-services/obsidian/library-scope/atoms.ts";
import type { LibraryScopeState } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { useUniqueId } from "@zotlit/ui";
import {
  citationsRevisionAtom,
  searchIndexRevisionAtom,
  zoteroRevisionAtom,
  zoteroQueryUnavailableRevisionAtom,
  zoteroStateAtom,
} from "@zotlit/zotero-reads/client/atoms.ts";
import type { LibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";

import type { QueryRowsUnread } from "./atoms.ts";
import { makeRunQueryCommand, readEveryRow } from "./atoms.ts";
import { CardsLayout } from "./cards-layout.tsx";
import type { PdfReadingDeps } from "./coverage-text.tsx";
import { CoverageText, useNoReading } from "./coverage-text.tsx";
import type { QueryViewRevision } from "./datasets.ts";
import { datasetSpec, grouping, revisionAffectsRows } from "./datasets.ts";
import { DelayedAction } from "./delayed-action.ts";
import { FilterButton } from "./filter-popover.tsx";
import { GroupEditor } from "./group-control.tsx";
import {
  ANNOTATIONS_LAYOUT,
  annotationsLayoutOptions,
  layoutOf,
} from "./layouts.ts";
import { ListLayout } from "./list-layout.tsx";
import { withLoadingNotice } from "./loading-notice.ts";
import { MatchList } from "./matches-cell.tsx";
import {
  defaultsOf,
  givesAnswers,
  groupsOf,
  isSearchUnsaved,
  phaseOf,
  QueryTaskProvider,
  rankedOf,
  recordsOf,
  shownView,
  useQueryViewState,
  warningsOf,
} from "./model.ts";
import {
  holdQueryViewModel,
  makeQueryViewModel,
  queryStateHandle,
} from "./model.ts";
import { PapersLayout } from "./papers-layout.tsx";
import { PropertiesMenu } from "./properties-menu.tsx";
import { groupOptions } from "./properties.ts";
import type { ShownChange } from "./query-file-document.ts";
import { QueryFileDocument } from "./query-file-document.ts";
import type { QueryFileText } from "./query-file-text.ts";
import type { QueryFiles } from "./query-files.ts";
import { ResultsMenu } from "./results-menu.tsx";
import type {
  FormulaIssue,
  QueryViewFailure,
  ResultSnapshot,
} from "./results.ts";
import {
  failedSnapshot,
  firstRowsText,
  formulaIssuesFrom,
  NO_RESULTS,
  readySnapshot,
  resultCause,
  shownRows,
} from "./results.ts";
import type { LayoutRows } from "./rows.ts";
import { layoutRows, nameableGroups } from "./rows.ts";
import {
  FindRow,
  SearchButton,
  SearchRow,
  useFindBar,
  useSearchBar,
} from "./search-control.tsx";
import { SortEditor } from "./sort-control.tsx";
import type { ChildQuery } from "./table-layout.tsx";
import { TableLayout } from "./table-layout.tsx";
import type { LiteratureNotes, VaultHost } from "./table-notes.ts";
import type { ResultTable } from "./table.ts";
import { resultTable } from "./table.ts";
import { queryToolbarControls } from "./toolbar.ts";
import { useVaultPropertyNames, vaultText } from "./vault-cell.tsx";
import { viewSortOptions } from "./vault-sort.ts";
import { ViewMenu } from "./view-menu.tsx";
import {
  ordersByRelevance,
  unusedNoteText,
  usedGroupBy,
  useViewProperties,
  viewProperties,
} from "./view-properties.ts";

import { DrawLatch } from "#core/query-view/draw-latch.ts";
import {
  LITERATURE_NOTE,
  parseQueryFile,
  PROBLEM_STOPS,
  sameSort,
  vaultName,
} from "#core/query-view/query-file.ts";
import {
  dropSearch,
  endWait,
  enterSearch,
  savedSearch,
  searchedView,
} from "#core/query-view/typed-search.ts";
import {
  citingCountNote,
  searchCoverageNote,
} from "#core/query-view/view-search.ts";
import { searchFault } from "#core/search-input/fault.ts";
import { shortWordHint } from "#core/search-input/short-word.ts";
import { queryRevisionAtom } from "#obsidian/item-query/atoms.ts";
import { QueryService } from "#obsidian/item-query/service.ts";
import { contextHint } from "#obsidian/query-view/context-hint.ts";
import {
  readerSource,
  readerWarningText,
  sourceText,
} from "#obsidian/query-view/reader-failure.ts";
import { ToolbarButton } from "#obsidian/query-view/toolbar-button.tsx";
import { ToolbarPopover } from "#obsidian/query-view/toolbar-popover.tsx";
import { ViewPlanner } from "#obsidian/query-view/view-plan/view-plan.ts";
import { serializeReply } from "#worker/item-query/render.ts";

export interface QueryViewDeps extends AnnotationsLayoutDeps {
  registry: ViewRegistryHandle;
  runtime: SubscriptionRuntime;
  cardFocus: Pick<QueryCardFocus, "hold">;
  nearScreen: (el: HTMLElement, near: () => void) => () => void;
  literatureNotes: LiteratureNotes;
  files: QueryFiles;
  pdfTexts: Atom.Atom<PdfTextState | null>;
  openSetting: (row: string) => void;
}

export interface QueryViewHost {
  scope: Scope;
  sourcePath: () => string;
  context: () => QueryContext | undefined;
  contextSource?: ContextSource;
  keepsRowsOnRebind?: boolean;
  onSelectView?: (name: string) => void;
  text: QueryFileText;
  textInNote?: boolean;
  openFile?: (event: MouseEvent) => void;
  start?: Promise<void>;
  layout?: Pick<
    AnnotationsLayoutHost,
    "gestures" | "onList" | "onEscape" | "showNewRecords" | "publishing"
  >;
  attachments?: () => readonly string[];
  libraries?: () => LibraryScope;
  displayOnly?: boolean;
  layouts?: readonly string[];
  defaults?: () => QueryViewDefaults;
  rows?: ItemRowGestures;
  onDevice?: OnDeviceFiles | undefined;
  reason?: (row: QueryViewRow) => string | null;
  fields?: (view: QueryFileView) => readonly string[];
  empty?: ComponentType<{ fallback: string }>;
  saveAs?: () => void;
  toolbar?: "host";
  rank?: () => readonly string[] | null;
  rowPass?: () => QueryRowPass | null;
}

export interface QueryViewDefaults {
  readonly sort?: readonly QueryFileSort[];
  readonly limit?: number;
}

export interface QueryRowPass {
  readonly key: string;
  keeps(indexedKey: string): boolean;
}

export interface QueryViewCapabilities {
  readonly views: boolean;
  readonly group: boolean;
  readonly filter: boolean;
  readonly limit: boolean;
  readonly properties: boolean;
  readonly columnWidth: boolean;
  readonly propertyPages: boolean;
  readonly search: boolean;
}

const EVERY_CHANGE: QueryViewCapabilities = Object.freeze({
  views: true,
  group: true,
  filter: true,
  limit: true,
  properties: true,
  columnWidth: true,
  propertyPages: true,
  search: true,
});

const DISPLAY_CHANGES: QueryViewCapabilities = Object.freeze({
  views: false,
  group: false,
  filter: false,
  limit: false,
  properties: false,
  columnWidth: false,
  propertyPages: false,
  search: false,
});

export interface QueryViewState {
  file: QueryFile | null;
  /** `shownView` gives the view that runs. */
  saved: QueryFileView | null;
  typed: TypedSearch | null;
  problems: readonly string[];
  textWarnings: readonly string[];
  phase: "waiting" | "idle" | "loading" | "ready" | "failed";
  results: ResultSnapshot | null;
  failure: QueryViewFailure | null;
  saveFailed: boolean;
  defaults: QueryViewDefaults;
}

export function problemText(problem: QueryFileProblem): string {
  switch (problem.code) {
    case "invalid-yaml":
      return m.query_view_problem_invalid_yaml({ message: problem.message });
    case "not-a-map":
      return m.query_view_problem_not_a_map();
    case "no-views":
      return m.query_view_problem_no_views();
    case "missing-key":
      return m.query_view_problem_missing_key({ key: problem.key });
    case "invalid-value":
      return m.query_view_problem_invalid_value({
        key: problem.key,
        value: JSON.stringify(problem.value) ?? String(problem.value),
      });
    case "duplicate-view-name":
      return m.query_view_problem_duplicate_view({ name: problem.name });
    case "search-not-text":
      return m.query_view_problem_search_not_text({
        value: JSON.stringify(problem.value),
      });
    case "empty-search":
      return m.query_view_problem_empty_search();
    case "file-search":
      return m.query_view_problem_file_search();
    case "unknown-key":
      return problem.suggestion === undefined
        ? m.query_view_problem_unknown_key({ key: problem.key })
        : m.query_view_problem_unknown_key_near({
            key: problem.key,
            suggestion: problem.suggestion,
          });
    default:
      problem satisfies never;
      return "";
  }
}

export function layoutProblems(view: QueryFileView): string[] {
  const problems: string[] = [];
  const group = usedGroupBy(view)?.property;
  if (group !== undefined && grouping(view.from, group) === undefined)
    problems.push(m.query_view_problem_group({ property: group }));
  const layout = layoutOf(view);
  if (!layout) problems.push(m.query_view_problem_layout({ type: view.type }));
  else if (!layout.datasets.includes(view.from ?? "annotations"))
    problems.push(
      m.query_view_problem_layout_dataset({
        layout: layout.name(),
        datasets: layout.datasets.join(", "),
      }),
    );
  return problems;
}

export function textProblems(
  file: QueryFile,
  view: QueryFileView | null,
  wanted: string | null,
): Pick<QueryViewState, "problems" | "textWarnings"> {
  const found = [...file.problems, ...(view?.problems ?? [])];
  const problems = found
    .filter((problem) => PROBLEM_STOPS[problem.code])
    .map(problemText);
  if (view) problems.push(...layoutProblems(view));
  else if (wanted !== null && file.views.length > 0)
    problems.push(m.query_view_problem_no_view({ name: wanted }));
  return {
    problems,
    textWarnings: found
      .filter((problem) => !PROBLEM_STOPS[problem.code])
      .map(problemText),
  };
}

export function canRunQueryView(
  state: Pick<QueryViewState, "file" | "problems"> & {
    view: QueryFileView | null;
  },
): boolean {
  return (
    state.file !== null && state.view !== null && state.problems.length === 0
  );
}

export const RERUN_DELAY_MS = 300;

interface ViewRun {
  view: QueryFileView;
  plan: ViewPlan;
  key: string;
  binding: string;
  listChanges: number;
  pass: QueryRowPass | null;
}

const FORMULA_READ_FAULTS: ReadonlySet<string> = new Set([
  "reads-faulted-formula",
  "unknown-formula",
]);

/** A cleared field has no text to tell of: the view shows its saved search again. */
export function noticeLostSearch({ text }: TypedSearch): void {
  if (text.trim() !== "")
    new BaseNotice(m.query_view_search_dropped({ search: text }));
}

export class QueryView extends Component implements HistorySurface {
  readonly model = makeQueryViewModel();
  readonly registry: ViewRegistryHandle;
  readonly state: ReturnType<typeof queryStateHandle>;
  #release: (() => void) | null;
  #releaseCommand: (() => void) | null;
  #finishRun: (() => void) | null = null;
  readonly #deps: QueryViewDeps;
  readonly #host: QueryViewHost;
  readonly #layout: AnnotationsLayout;
  readonly #planner: ViewPlanner;
  readonly #document: QueryFileDocument;
  readonly #runCommand = makeRunQueryCommand();
  readonly #tasks: ViewRunner;
  #cardsShown = false;
  #shownRequest: string | null = null;
  #everyRow: Effect.Effect<
    readonly QueryViewRow[],
    QueryRowsUnread | ItemQueryError,
    ViewServices
  > | null = null;
  #runRequest: string | null = null;
  #runQuery: ViewPlan["request"] | null = null;
  #runScope: LibraryScopeState | null = null;
  #shownViewName: string | null = null;
  #shownDataset: QueryFileDataset | null = null;
  #shownBinding: string | null = null;
  #settled: Promise<void> = Promise.resolve();
  #waiting: {
    open: boolean;
    asked: boolean;
    first: PromiseWithResolvers<void>;
  } | null = null;
  #subscriptions: DisposableStack | null = null;
  #rendered = false;
  readonly #cards = new DrawLatch(
    () => this.#layout.store.getState().annotations,
  );
  readonly #records = new DrawLatch(
    () => (this.state.getState().results ?? NO_RESULTS).records,
  );
  readonly #listRerun = new DelayedAction(RERUN_DELAY_MS);
  readonly #mount = new DelayedAction(0);
  #listChanges = 0;
  #el: HTMLElement | null = null;
  constructor(deps: QueryViewDeps, host: QueryViewHost) {
    super();
    this.#deps = deps;
    this.registry = deps.registry;
    this.#release = holdQueryViewModel(this.registry, this.model);
    this.#releaseCommand = this.registry.mount(this.#runCommand);
    this.#tasks = makeViewRunner(this.registry);
    this.state = queryStateHandle(this.registry, this.model);
    this.#host = host;
    this.#document = new QueryFileDocument(host, {
      show: (change) => this.#choose(change),
      saveFailed: (saveFailed) => this.state.setState({ saveFailed }),
      win: () => this.#win(),
    });
    this.#layout = new AnnotationsLayout(deps, {
      ...host.layout,
      scope: host.scope,
      sourcePath: host.sourcePath,
      onListChanged: () => this.#listChanged(),
      rerun: () => this.refresh(),
    });
    this.#planner = new ViewPlanner({
      context: () => host.context(),
      libraries: () => host.libraries?.(),
      fields: (view) => host.fields?.(view) ?? [],
      host: () => this.vaultHost(),
      notes: deps.literatureNotes,
    });
    if (host.start) this.#wait(host.start);
  }

  get document(): QueryFileDocument {
    return this.#document;
  }

  get layout(): AnnotationsLayout {
    return this.#layout;
  }

  get historyAttachment(): string | null {
    return this.#layout.historyAttachment;
  }

  stepHistory(direction: HistoryDirection): void {
    const attachmentKey = this.historyAttachment;
    if (attachmentKey !== null)
      this.#layout.stepHistory(direction, attachmentKey);
  }

  get pdfReading(): PdfReadingDeps {
    return this.#deps;
  }

  get tableDeps(): {
    query: ChildQuery & Pick<QueryHandle, "on">;
    literatureNotes: LiteratureNotes;
    readers: TargetOpenGesture;
  } {
    const { literatureNotes, opener } = this.#deps;
    return {
      query: {
        on: (_event, listener) =>
          this.registry.subscribe(queryRevisionAtom, listener),
        run: (request) => {
          const libraries = this.#host.libraries?.();
          return Effect.flatMap(QueryService, (query) =>
            query.run(libraries ? { ...request, libraries } : request),
          );
        },
      },
      literatureNotes,
      readers: viewTargetOpener(this.registry, opener),
    };
  }

  vaultHost(): VaultHost | null {
    if (this.#host.contextSource !== "note") return null;
    const itemKey = this.#host.context()?.item;
    return itemKey ? { path: this.#host.sourcePath(), itemKey } : null;
  }

  get read(): Promise<void> {
    return this.#settled;
  }

  get settled(): Promise<void> {
    return this.#settled
      .then(() => this.#layout.read)
      .then(() => this.#tasks.settled())
      .then(() => this.#rowsDrawn());
  }

  async #rowsDrawn(): Promise<void> {
    if (!this.#rendered || this.#cardsShown) return;
    const { phase, results } = this.state.getState();
    if (phase === "ready" && results !== null) await this.#records.drawn();
  }

  async shownIn(el: HTMLElement): Promise<void> {
    if (el.closest(".print") === null || !this.#rendered) return this.settled;
    return this.drawn();
  }

  async drawn(): Promise<void> {
    await this.settled;
    if (!this.#rendered) return;
    if (this.#cardsShown) return this.#cards.drawn();
  }

  drewRecords(records: ResultSnapshot["records"]): void {
    this.#records.drew(records);
  }

  holdRows(): () => void {
    return this.#records.hold();
  }

  drewCards(cards: AnnotState["annotations"]): void {
    this.#cards.drew(cards);
  }

  override onload(): void {
    this.#release ??= holdQueryViewModel(this.registry, this.model);
    this.addChild(this.#layout);
    const rerun = () => this.refresh();
    const subscriptions = new DisposableStack();
    this.#subscriptions = subscriptions;
    this.#releaseCommand ??= this.registry.mount(this.#runCommand);
    subscriptions.defer(this.registry.mount(queryRevisionAtom));
    const onRevision = (revision: QueryViewRevision) => () => {
      if (
        revisionAffectsRows(
          revision,
          this.state.getState().saved?.from,
          this.#runQuery ?? {},
        )
      )
        rerun();
    };
    subscriptions.defer(
      this.registry.subscribe(queryRevisionAtom, onRevision("query-data")),
    );
    subscriptions.defer(this.registry.mount(zoteroStateAtom));
    for (const [atom, revision] of [
      [zoteroRevisionAtom, "database"],
      [zoteroQueryUnavailableRevisionAtom, "database"],
      [searchIndexRevisionAtom, "search-index"],
      [citationsRevisionAtom, "citations"],
    ] as const) {
      subscriptions.defer(this.registry.mount(atom));
      subscriptions.defer(this.registry.subscribe(atom, onRevision(revision)));
    }
    subscriptions.defer(this.registry.mount(libraryScopeRevisionAtom));
    subscriptions.defer(
      this.registry.subscribe(libraryScopeRevisionAtom, () => {
        // The Library View can answer the change of the scope first, with a run for other libraries.
        if (this.#runScope !== this.registry.get(libraryScopeStateAtom))
          rerun();
      }),
    );
    const replan = () => {
      this.#planner.notesChanged();
      this.contextChanged();
    };
    const notes = this.#deps.literatureNotes;
    subscriptions.defer(notes.on("changed", replan));
    subscriptions.defer(notes.on("frontmatter-changed", replan));
    subscriptions.defer(() => this.#cancelRerun());
    subscriptions.defer(this.#document.follow());
  }

  #listChanged(): void {
    this.#listChanges += 1;
    this.#listRerun.schedule(this.#win(), () => this.#refresh(true));
  }

  #cancelRerun(): void {
    this.#listRerun.cancel();
  }

  #win(): Window {
    return this.#el?.win ?? window;
  }

  override onunload(): void {
    void this.flush();
    this.registry.set(this.#runCommand, Atom.Reset);
    this.#finishRun?.();
    this.#finishRun = null;
    this.#releaseCommand?.();
    this.#releaseCommand = null;
    void this.#tasks[Symbol.asyncDispose]();
    this.#subscriptions?.dispose();
    this.#subscriptions = null;
    this.#release?.();
    this.#release = null;
    this.#shownRequest = null;
    this.#runRequest = null;
    this.#mount.cancel();
    this.#rendered = false;
    this.#el = null;
    this.#cards.release();
    this.#records.release();
  }

  get printing(): boolean {
    return this.#el?.closest(".print") != null;
  }

  render(el: HTMLElement, when: "now" | "next-task" = "now"): void {
    el.addClass("zt-query-view");
    this.#el = el;
    this.#rendered = true;
    const draw = () =>
      this.#layout.render(
        el,
        <ViewRegistryProvider registry={this.registry}>
          <QueryTaskProvider
            value={(task, failed) => this.runTask(task, failed)}
          >
            <QueryViewBody view={this} />
          </QueryTaskProvider>
        </ViewRegistryProvider>,
      );
    if (when === "now") draw();
    else this.#mount.schedule(el.win, draw);
  }

  setText(text: string): void {
    this.#document.setText(text);
  }

  /** Includes a text that waits for its answer after Enter, because the file does not hold it yet. */
  get unsavedSearch(): TypedSearch | null {
    const state = this.state.getState();
    return state.typed?.entered || isSearchUnsaved(state) ? state.typed : null;
  }

  /** Shows the first text of this view, with the typed search that an earlier view of the same block held. */
  resumeSearch(text: string, typed: TypedSearch): void {
    const { name } = typed.view;
    if (parseQueryFile(text).views.some((view) => view.name === name))
      this.selectView(name);
    this.state.setState({ typed });
    this.setText(text);
  }

  contextChanged(): void {
    this.state.setState({ defaults: this.#host.defaults?.() ?? {} });
    const state = this.state.getState();
    const { file, problems } = state;
    const view = shownView(state);
    if (!file || !view || problems.length > 0) return;
    if (this.#runKey(this.#planner.plan(file, view)) !== this.#runRequest)
      this.refresh();
    else
      this.state.setState(({ results }) => ({
        results: results && { ...results, records: [...results.records] },
      }));
  }

  /** Stops the run and the reads of its cards, and forgets its request, so that the next `contextChanged` runs the query again even when it asks for the same rows. */
  abandonRun(): void {
    this.#stopRun();
    this.#layout.cancelReads();
    this.#runRequest = null;
    this.#shownRequest = null;
  }

  clear(): void {
    this.#document.clear();
    this.state.setState({ file: null });
    this.#runRequest = null;
    this.refresh();
  }

  get canSave(): boolean {
    return this.#document.canSave;
  }

  get unsavedLine(): "open-note" | "not-saved" | null {
    if (this.canSave && !this.state.getState().saveFailed) return null;
    return this.#host.textInNote === true ? "open-note" : "not-saved";
  }

  flush(): Promise<void> {
    return this.#document.flush();
  }

  /** Unlike Escape, drops also a text that waits for its answer after Enter, because the answer would save it. */
  discardTypedSearch(): void {
    if (this.state.getState().typed === null) return;
    this.state.setState({ typed: null });
    this.#choose();
  }

  typeSearch(text: string): void {
    const { view } = this.#document;
    if (!view) return;
    const { typed } = this.state.getState();
    const runs =
      text.trim() === "" || searchFault(text) === null
        ? text
        : (typed?.runs ?? null);
    const answer = text.trim() === "" ? null : (typed?.answer ?? null);
    this.state.setState({
      typed: { text, runs, answer, view, entered: false },
    });
    this.#choose();
  }

  dropSearch(): void {
    const { typed } = this.state.getState();
    const next = dropSearch(typed);
    if (next === typed) return;
    this.state.setState({ typed: next });
    this.#choose();
  }

  enterSearch(): void {
    const { file, view } = this.#document.takeLatest();
    if (!file || !view) return;
    const state = this.state.getState();
    const { typed, results } = state;
    const next = enterSearch(file, file.views.indexOf(view), {
      typed: typed ?? savedSearch(view, results?.search ?? null),
      answers: givesAnswers(state),
    });
    this.state.setState({ typed: next.typed });
    if (next.file) this.#document.replaceFile(next.file);
  }

  #applyAnswer(answer: SearchReading): void {
    const { typed } = this.state.getState();
    if (typed?.runs !== answer.text) return;
    this.state.setState({ typed: { ...typed, answer } });
    if (typed.entered) this.enterSearch();
    else this.#choose();
  }

  runTask<E>(
    task: Effect.Effect<void, E, ViewServices>,
    failed: () => NoticeMessage | undefined = () => undefined,
  ): () => void {
    const fiber = this.#tasks.run(
      reportOutcome(task, { success: () => undefined, error: failed }).pipe(
        withLogCategory("query-view"),
      ),
    );
    return () => fiber.interruptUnsafe();
  }

  get run(): ViewRunner["run"] {
    return this.#tasks.run;
  }

  get contextSource(): ContextSource | undefined {
    return this.#host.contextSource;
  }

  get can(): QueryViewCapabilities {
    return this.#host.displayOnly === true ? DISPLAY_CHANGES : EVERY_CHANGE;
  }

  setByResearcher(view: QueryFileView): {
    sort: readonly QueryFileSort[];
    limit: number | undefined;
  } {
    const { defaults } = this.state.getState();
    const sort = view.sort ?? [];
    return {
      sort: sameSort(sort, defaults.sort ?? []) ? [] : sort,
      limit: view.limit === defaults.limit ? undefined : view.limit,
    };
  }

  get layouts(): readonly string[] | undefined {
    return this.#host.layouts;
  }

  get rows(): ItemRowGestures | undefined {
    return this.#host.rows;
  }

  get onDevice(): OnDeviceFiles | undefined {
    return this.#host.onDevice;
  }

  reason(row: QueryViewRow): string | null {
    return this.#host.reason?.(row) ?? null;
  }

  get empty(): ComponentType<{ fallback: string }> | undefined {
    return this.#host.empty;
  }

  get saveAs(): QueryViewHost["saveAs"] {
    return this.#host.saveAs;
  }

  get hostsToolbar(): boolean {
    return this.#host.toolbar === "host";
  }

  get openFile(): QueryViewHost["openFile"] {
    return this.#host.openFile;
  }

  selectView(name: string | null): void {
    this.registry.set(this.model.wanted, name);
    this.#document.selectView(name);
  }

  get viewName(): string | null {
    return this.registry.get(this.model.wanted);
  }

  pickView(name: string): void {
    this.#document.pickView(name);
  }

  /** Keeps the text also in a file with no views, because a person can still repair a mistake in its text. */
  #typedOver(
    file: QueryFile,
    view: QueryFileView | null,
    { renamed }: { renamed: boolean },
  ): TypedSearch | null {
    const { typed } = this.state.getState();
    if (file.views.length === 0) return typed;
    if (!typed || !view) return null;
    if (typed.view.name !== view.name && !renamed) return null;
    const { runs, answer } = typed;
    if (runs === null) return { ...typed, view };
    const place = file.views.indexOf(view);
    return {
      ...typed,
      view: searchedView(file, place, { text: runs, answer }),
    };
  }

  #choose({ renamed = false, fromOutside = false }: ShownChange = {}): void {
    const { file, view, wanted, viewName } = this.#document;
    this.registry.set(this.model.wanted, viewName);
    if (!file) return;
    const search = this.unsavedSearch;
    const typed = this.#typedOver(file, view, { renamed });
    const shown = view && (typed?.view ?? view);
    const { problems, textWarnings } = textProblems(file, shown, wanted);
    this.state.setState({ file, saved: view, typed, problems, textWarnings });
    if (fromOutside && search !== null && typed === null)
      noticeLostSearch(search);
    if (
      shown &&
      problems.length === 0 &&
      this.#runKey(this.#planner.plan(file, shown)) === this.#runRequest
    ) {
      if (this.#shownRequest === this.#runRequest) this.#redraw(shown);
      return;
    }
    this.refresh();
  }

  #redraw(view: QueryFileView): void {
    const cards = drawsCards(view);
    if (cards === this.#cardsShown) return;
    const records = this.state.getState().results?.records ?? [];
    const rows = records.map(({ row, group }) => ({
      annotationKey: row.indexedKey,
      attachmentKey: row.attachmentIndexedKey ?? row.indexedKey,
      ...(group && { group }),
    }));
    this.#settled = this.#show(this.#shownRequest, cards ? rows : null);
  }

  everyRowTable(): Effect.Effect<
    ResultTable,
    QueryRowsUnread | ItemQueryError,
    ViewServices
  > {
    const every = this.state.getState().results?.overflowed
      ? this.#everyRow
      : null;
    return every === null
      ? Effect.sync(() => this.table())
      : Effect.map(withLoadingNotice(every), (rows) => this.table(rows));
  }

  table(
    rows: readonly QueryViewRow[] = this.state.getState().results?.rows ?? [],
  ): ResultTable {
    const state = this.state.getState();
    const view = shownView(state);
    const notes = this.#deps.literatureNotes;
    const host = this.vaultHost();
    return resultTable(
      rows,
      view
        ? viewProperties(state.file, view).visible.filter(
            ({ path }) => path !== LITERATURE_NOTE,
          )
        : [],
      (row, path) => {
        const name = vaultName(path);
        return name === null
          ? undefined
          : vaultText(notes.read(row.indexedKey, name, host));
      },
    );
  }

  #binding(): string {
    return JSON.stringify([
      this.#host.context() ?? null,
      this.#host.libraries?.() ?? null,
    ]);
  }

  #runKey(plan: ViewPlan): string {
    return JSON.stringify([plan.key, this.#host.rowPass?.()?.key ?? null]);
  }

  refresh(): void {
    this.#refresh(false);
  }

  #wait(start: Promise<void>): void {
    const waiting = {
      open: false,
      asked: false,
      first: Promise.withResolvers<void>(),
    };
    this.#waiting = waiting;
    this.#settled = waiting.first.promise;
    this.state.setState({ phase: "waiting" });
    void start.then(() => {
      waiting.open = true;
      if (waiting.asked) this.refresh();
      else this.state.setState({ phase: "idle" });
    });
  }

  #refresh(fromList: boolean): void {
    const waiting = this.#waiting;
    if (waiting && !waiting.open) {
      waiting.asked = true;
      return;
    }
    this.#waiting = null;
    try {
      this.#run(fromList);
    } finally {
      if (waiting) {
        const { first } = waiting;
        if (this.#settled === first.promise) this.#settled = Promise.resolve();
        first.resolve(this.#settled);
      }
    }
  }

  #stopRun(): void {
    this.#finishRun?.();
    this.#finishRun = null;
    this.registry.set(this.#runCommand, Atom.Reset);
  }

  #run(fromList: boolean): void {
    this.#stopRun();
    const state = this.state.getState();
    const { file, problems } = state;
    const view = shownView(state);
    if (!file || !view || !canRunQueryView({ file, view, problems })) {
      this.#runRequest = null;
      void this.#show(null);
      this.state.setState({
        typed: endWait(state.typed),
        phase: "idle",
        results: null,
        failure: null,
      });
      return;
    }
    const plan = this.#planner.plan(file, view);
    const key = this.#runKey(plan);
    const binding = this.#binding();
    this.#runRequest = key;
    const run: ViewRun = {
      view,
      plan,
      key,
      binding,
      listChanges: this.#listChanges,
      pass: this.#host.rowPass?.() ?? null,
    };
    if (plan.fault) {
      this.#fail(run, plan.fault.diagnostic, NO_RESULTS.formulaIssues);
      return;
    }
    if (
      this.#shownRequest !== null &&
      this.#shownBinding !== binding &&
      !this.#host.keepsRowsOnRebind
    ) {
      void this.#show(null);
      this.state.setState({ results: null });
    }
    if (this.#shownRequest !== key) this.state.setState({ phase: "loading" });
    const completion = Promise.withResolvers<void>();
    this.#settled = completion.promise;
    this.#finishRun = () => completion.resolve();
    this.#runQuery = plan.request;
    this.#runScope = this.registry.get(libraryScopeStateAtom);
    this.registry.set(this.#runCommand, {
      request: plan.request,
      pass: run.pass,
      awaitedKeys:
        key === this.#shownRequest
          ? this.#layout.annotationKeysAwaitingQuery
          : [],
      land: (outcome, storedKeys) =>
        this.#land(run, outcome, { storedKeys, fromList }),
      fail: () =>
        this.#fail(
          run,
          { code: "query-failed", message: "", hint: "" },
          NO_RESULTS.formulaIssues,
        ),
      done: () => completion.resolve(),
    });
  }

  async #land(
    run: ViewRun,
    outcome: QueryViewOutcome,
    {
      storedKeys,
      fromList,
    }: { storedKeys: ReadonlySet<string>; fromList: boolean },
  ): Promise<void> {
    const { view, plan, key, listChanges } = run;
    switch (outcome.kind) {
      case "cancelled":
        return;
      case "failed":
        this.#fail(
          run,
          serializeReply(outcome.diagnostic),
          formulaIssuesFrom(outcome, plan.request.formulas, this.#library()),
        );
        return;
      case "result": {
        const result = outcome.result;
        const { search } = result;
        const text = plan.request.search ?? "";
        if (search && key === this.#runRequest) {
          this.#applyAnswer({ text, search });
          const replaced = key !== this.#runRequest;
          if (replaced) return;
        }
        const named = (result.rows ?? []).map((row) => row.indexedKey);
        const rerun = key === this.#shownRequest;
        const cause = resultCause({
          fromList,
          sameRequest: rerun,
          listChangedWhileRunning: listChanges !== this.#listChanges,
        });
        if (this.#layout.keepsBack(named, cause)) return;
        const rank = this.#host.rank?.() ?? null;
        const rows = ranked(result.rows ?? [], rank);
        const layout = (rows: readonly QueryViewRow[]) =>
          rank === null ? plan.layout(rows) : rankedLayout(rows, view);
        const shown = layout(rows);
        if (this.#layout.waitsForEditor(shown.rows, cause)) return;
        this.#everyRow = result.overflowed
          ? readEveryRow(plan.request, run.pass).pipe(
              Effect.map((every) =>
                shownRows(layout(ranked(every, rank)), every),
              ),
            )
          : null;
        this.state.setState({
          phase: "ready",
          results: readySnapshot(result, shown, {
            rows,
            ranked: rank !== null,
            formulaIssues: formulaIssuesFrom(
              outcome,
              plan.request.formulas,
              this.#library(),
            ),
            searchText: plan.request.search,
          }),
          failure: null,
        });
        const current = shownView(this.state.getState()) ?? view;
        await this.#show(
          key,
          drawsCards(current) ? shown.rows : null,
          rerun ? { storedKeys } : undefined,
        );
        this.#shownViewName = view.name;
        this.#shownDataset = view.from ?? "annotations";
        this.#shownBinding = run.binding;
        return;
      }
      default:
        outcome satisfies never;
    }
  }

  #fail(
    { view, plan, key, binding }: ViewRun,
    diagnostic: QueryViewFailure["diagnostic"],
    issues: NameDictionary<FormulaIssue>,
  ): void {
    const reader = readerSource(diagnostic, this.#library());
    const kept =
      !FORMULA_READ_FAULTS.has(diagnostic.code) &&
      (this.#shownRequest === key ||
        (this.#shownRequest !== null &&
          this.#shownViewName === view.name &&
          this.#shownDataset === (view.from ?? "annotations") &&
          this.#shownBinding === binding));
    if (!kept) void this.#show(null);
    const span =
      "location" in diagnostic && diagnostic.location?.argument === "filter"
        ? diagnostic.location.span
        : undefined;
    const at = plan.fault?.at ?? (span ? plan.locate(span) : null);
    this.state.setState((state) => ({
      typed: endWait(state.typed),
      ...failedSnapshot(state.results, kept, {
        diagnostic,
        reader,
        filterIssue: at && {
          ...at,
          message: sourceText(reader),
        },
        formulaIssues: issues,
      }),
    }));
  }

  #library(): LibraryRead {
    return this.registry.get(zoteroStateAtom);
  }

  async #show(
    key: string | null,
    rows: Parameters<AnnotationsLayout["showRows"]>[0] | null = [],
    rerun?: Parameters<AnnotationsLayout["showRows"]>[2],
  ): Promise<void> {
    this.#shownRequest = key;
    if (key === null) {
      this.#shownViewName = null;
      this.#shownBinding = null;
    }
    this.#cardsShown = key !== null && rows !== null;
    if (key === null || rows === null) {
      this.#layout.clear();
      return;
    }
    await this.#layout.showRows(rows, this.#host.attachments?.() ?? [], rerun);
  }
}

const hasFailed = (s: QueryViewState) => s.phase === "failed";

function Problems({ view }: { view: QueryView }) {
  const problems = useQueryViewState(view, (s) => s.problems);
  const failed = useQueryViewState(view, hasFailed);
  const diagnostic = useQueryViewState(view, (s) => s.failure?.diagnostic);
  const reader = useQueryViewState(view, (s) => s.failure?.reader);
  const marked = useQueryViewState(
    view,
    (s) => (s.failure?.filterIssue ?? null) !== null && s.results !== null,
  );
  const unresolved = useAnnotStore((s) => s.unresolved);
  const hint =
    failed && diagnostic ? contextHint(diagnostic, view.contextSource) : null;
  return (
    <>
      {hint !== null && (
        <Notice
          tone="info"
          announce="none"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-context-hint=""
        >
          {hint}
        </Notice>
      )}
      {problems.length > 0 && (
        <Notice
          variant="outline"
          tone="error"
          className="zt:mx-3 zt:mt-2"
          data-query-problems=""
        >
          {problems.map((problem) => (
            <p key={problem} className="zt:m-0">
              {problem}
            </p>
          ))}
        </Notice>
      )}
      {failed && marked && (
        <Notice
          tone="error"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-filter-error=""
        >
          {m.query_view_filter_error()}
        </Notice>
      )}
      {failed && !marked && diagnostic && reader !== undefined && (
        <Notice
          variant="outline"
          tone="error"
          className="zt:mx-3 zt:mt-2"
          data-query-diagnostic={diagnostic.code}
        >
          <p className="zt:m-0 zt:font-semibold">{m.query_view_failed()}</p>
          <DiagnosticText reader={reader} />
        </Notice>
      )}
      {unresolved.length > 0 && (
        <Notice
          tone="warning"
          announce="none"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-unresolved={unresolved.length}
        >
          {m.query_view_unresolved({
            count: unresolved.length,
            keys: unresolved.join(", "),
          })}
        </Notice>
      )}
    </>
  );
}

function DiagnosticText({ reader }: { reader: QueryViewFailure["reader"] }) {
  if (typeof reader === "string")
    return <p className="zt:m-0 zt:mt-1">{reader}</p>;
  const { sentence, corrections, excerpt } = readerDiagnostic(reader);
  if (!excerpt) return <p className="zt:m-0 zt:mt-1">{readerText(reader)}</p>;
  return (
    <>
      <pre className="zt:m-0 zt:mt-1 zt:overflow-auto zt:text-xs zt:whitespace-pre-wrap">
        {sentence}
        {"\n"}
        {excerpt.line}
        {"\n"}
        {" ".repeat(excerpt.from)}
        <span className="zt:text-(--text-error)">
          {"^".repeat(excerpt.length)}
        </span>
      </pre>
      {corrections.length > 0 && (
        <p className="zt:m-0 zt:mt-1">{correctionsText(corrections)}</p>
      )}
    </>
  );
}

function UnusedNote({ view }: { view: QueryView }) {
  const current = useQueryViewState(view, shownView);
  const entries = useViewProperties(view);
  if (!current || !entries) return null;
  const text = unusedNoteText(current, entries);
  if (text === "") return null;
  return (
    <p
      className="zt:mx-3 zt:mt-1 zt:mb-0 zt:text-xs zt:text-(--text-muted) zt:in-[.print]:hidden"
      data-query-unused=""
    >
      {text}
    </p>
  );
}

function Warnings({ view }: { view: QueryView }) {
  const warnings = useQueryViewState(view, warningsOf);
  const textWarnings = useQueryViewState(view, (s) => s.textWarnings);
  const searching = useAnnotStore((s) => s.filterQuery.trim() !== "");
  const firstRows = useQueryViewState(view, (s) =>
    s.results ? firstRowsText(s.results, searching) : null,
  );
  const search = useQueryViewState(view, (s) => s.results?.search?.search);
  const citations = useQueryViewState(view, (s) => s.results?.citations);
  const noReading = useNoReading(view.pdfReading);
  const coverage =
    (search ? searchCoverageNote({ ...search, noReading }) : null) ??
    (citations ? citingCountNote(citations, noReading) : null);
  if (
    warnings.length === 0 &&
    textWarnings.length === 0 &&
    firstRows === null &&
    coverage === null
  )
    return null;
  return (
    <>
      {textWarnings.map((warning) => (
        <Notice
          key={warning}
          tone="warning"
          announce="none"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-text-warning=""
        >
          {warning}
        </Notice>
      ))}
      {firstRows !== null && (
        <Notice
          tone="info"
          announce="none"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-first-rows=""
        >
          {firstRows}
        </Notice>
      )}
      {coverage !== null && (
        <Notice
          tone="info"
          announce="none"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-search-coverage={coverage.kind}
        >
          <CoverageText
            note={coverage}
            openSetting={view.pdfReading.openSetting}
          />
        </Notice>
      )}
      {warnings.map((warning) => (
        <Notice
          key={warning.message}
          tone="warning"
          announce="none"
          className="zt:mx-3 zt:mt-2 zt:mb-0"
          data-query-warning={warning.code}
        >
          {readerWarningText(warning)}
        </Notice>
      ))}
    </>
  );
}

export function bodyShows(
  s: Pick<QueryViewState, "results" | "phase" | "problems">,
): "rows" | "empty" | "problem" {
  const count = s.results?.count ?? 0;
  if (s.phase === "ready") return count > 0 ? "rows" : "empty";
  if (s.problems.length > 0 || (s.phase === "failed" && count === 0))
    return "problem";
  return "rows";
}

function NoResults({ view }: { view: QueryView }) {
  const dataset = useQueryViewState(view, (s) => s.saved?.from);
  const filtered = useQueryViewState(
    view,
    (s) => s.file?.filters !== undefined || s.saved?.filters !== undefined,
  );
  const shortWord = useQueryViewState(view, (s) =>
    shortWordHint(s.results?.search?.search),
  );
  const Empty = view.empty;
  const sentence = datasetSpec(dataset).empty();
  return (
    <PaneMessage data-query-empty="">
      {Empty ? (
        <Empty fallback={sentence} />
      ) : (
        <>
          {sentence}
          {shortWord !== null && (
            <p className="zt:m-0 zt:mt-1" data-query-empty-short-word="">
              {shortWord}
            </p>
          )}
          {filtered && (
            <p className="zt:m-0 zt:mt-1" data-query-empty-hint="">
              {m.query_view_no_results_filter_hint()}
            </p>
          )}
        </>
      )}
    </PaneMessage>
  );
}

function UnsavedLine({ view }: { view: QueryView }) {
  useQueryViewState(view, phaseOf);
  useQueryViewState(view, (s) => s.saveFailed);
  const line = view.unsavedLine;
  if (line === null) return null;
  return (
    <p
      className="zt:mx-3 zt:mt-1 zt:mb-0 zt:text-xs zt:text-(--text-faint) zt:in-[.print]:hidden"
      data-query-read-only=""
    >
      {line === "open-note"
        ? m.query_view_read_only()
        : m.query_view_not_saved()}
    </p>
  );
}

function drawsCards(view: QueryFileView): boolean {
  return layoutOf(view) === ANNOTATIONS_LAYOUT;
}

function ranked<Row extends { indexedKey: string }>(
  rows: readonly Row[],
  rank: readonly string[] | null,
): readonly Row[] {
  if (rank === null) return rows;
  const place = new Map(rank.map((key, index) => [key, index]));
  return rows.toSorted(
    (a, b) =>
      (place.get(a.indexedKey) ?? rank.length) -
      (place.get(b.indexedKey) ?? rank.length),
  );
}

function rankedLayout(
  rows: readonly QueryViewRow[],
  view: QueryFileView,
): LayoutRows & { dropped: boolean } {
  const kept =
    view.limit === undefined || view.limit === null
      ? rows
      : rows.slice(0, view.limit);
  return { ...layoutRows(kept, view), dropped: kept.length < rows.length };
}

function LayoutBody({ view }: { view: QueryView }) {
  const type = useQueryViewState(view, (s) =>
    s.saved ? layoutOf(s.saved)?.type : null,
  );
  switch (type) {
    case null:
      return null;
    case "list":
      return <ListLayout view={view} />;
    case "cards":
      return <CardsLayout view={view} />;
    case "table":
      return <TableLayout view={view} />;
    case "papers":
      return <PapersLayout view={view} />;
    default:
      return <AnnotationsCards view={view} />;
  }
}

function AnnotationsCards({ view }: { view: QueryView }) {
  const shown = useQueryViewState(view, shownView);
  const cards = useAnnotStore((s) => s.annotations);
  useLayoutEffect(() => view.drewCards(cards), [view, cards]);
  const records = useQueryViewState(view, recordsOf);
  const footer = useMemo(() => {
    const matches = new Map(
      records.map(({ row }) => [row.indexedKey, row.values.matches]),
    );
    return (annotationKey: string) => (
      <MatchList
        value={matches.get(annotationKey)}
        className="zt:text-xs zt:text-muted-foreground"
      />
    );
  }, [records]);
  const options = annotationsLayoutOptions(shown);
  const display = useMemo<CardDisplay>(
    () => ({
      comment: options.showComment,
      tags: options.showTags,
      page: options.showPage,
    }),
    [options.showComment, options.showTags, options.showPage],
  );
  return (
    <CardDisplayContext value={display}>
      <CardFooterContext value={footer}>
        <AnnotList collapsed cardWidth={options.cardWidth} />
      </CardFooterContext>
    </CardDisplayContext>
  );
}

function OpenFileButton({ view }: { view: QueryView }) {
  const { openFile } = view;
  if (!openFile) return null;
  return (
    <ToolbarButton
      icon="external-link"
      label={m.query_view_open_file()}
      labelClassName={cn("zt:sr-only")}
      data-query-open-file=""
      onClick={(event) => openFile(event.nativeEvent)}
    />
  );
}

export function SaveAsButton({ view }: { view: QueryView }) {
  const { saveAs } = view;
  if (!saveAs) return null;
  return (
    <ToolbarButton
      icon="file-plus"
      label={m.annot_view_save_as_query_file()}
      data-query-save-as=""
      onClick={() => saveAs()}
    />
  );
}

export function SortButton({ view }: { view: QueryView }) {
  const current = useQueryViewState(view, shownView);
  const { literatureNotes } = view.tableDeps;
  const names = useVaultPropertyNames(literatureNotes);
  const properties = useViewProperties(view, names);
  const ranked = useQueryViewState(view, rankedOf);
  useQueryViewState(view, defaultsOf);
  if (!current || !properties) return null;
  const sort = current.sort ?? [];
  const set = view.setByResearcher(current).sort;
  const labelOf = (path: string) => properties.entry(path).label;
  const bestMatchFirst = !ranked && ordersByRelevance(current);
  return (
    <ToolbarPopover
      icon="arrow-up-down"
      label={
        bestMatchFirst
          ? m.query_view_sort_best_match_label()
          : m.query_view_sort()
      }
      active={set.length > 0}
      count={set.length}
      hook="sort"
      {...(ranked && { off: m.query_view_sort_ranked() })}
    >
      <SortEditor
        value={sort}
        bestMatchFirst={bestMatchFirst}
        options={viewSortOptions(current.from, names, {
          labelOf,
          typeOf: (name) => literatureNotes.propertyType(name),
        })}
        unused={properties.unused.sort}
        labelOf={labelOf}
        onChange={(next) =>
          view.document.editView({ sort: next.length > 0 ? next : undefined })
        }
      />
    </ToolbarPopover>
  );
}

function GroupButton({ view }: { view: QueryView }) {
  const current = useQueryViewState(view, shownView);
  const groups = useQueryViewState(view, groupsOf);
  const properties = useViewProperties(view);
  const [open, setOpen] = useState(false);
  if (!current || !properties) return null;
  return (
    <ToolbarPopover
      icon="layout-list"
      label={m.query_view_group()}
      active={current.groupBy !== undefined}
      hook="group"
      onOpen={() => setOpen(true)}
      onClose={() => setOpen(false)}
    >
      <GroupEditor
        value={{ groupBy: current.groupBy, groupOrder: current.groupOrder }}
        options={groupOptions(
          current.from,
          (path) => properties.entry(path).label,
        )}
        unused={properties.unused.groupBy !== null}
        labelOf={(path) => properties.entry(path).label}
        groups={groups}
        onChange={(next) =>
          view.document.editView({
            groupBy: next.groupBy,
            groupOrder: next.groupOrder,
          })
        }
        nameable={open ? nameableGroups(current, groups) : []}
        onName={(group, name) => view.document.nameGroup(group, name)}
      />
    </ToolbarPopover>
  );
}

function QueryViewBody({ view }: { view: QueryView }) {
  const search = useSearchBar(view);
  const find = useFindBar();
  const shows = useQueryViewState(view, bodyShows);
  const toolbarName = useUniqueId();
  const controls = queryToolbarControls(view.can, {
    openFile: view.openFile !== undefined,
    saveAs: view.saveAs !== undefined,
  });
  const has = (control: Parameters<typeof controls.includes>[0]) =>
    controls.includes(control);
  return (
    <div
      className="zt:group/root zt:flex zt:h-full zt:min-h-0 zt:grow zt:flex-col zt:in-[.print]:h-auto zt:not-in-[.print]:in-[.zt-query-note]:max-h-[var(--zt-query-note-max-height,500px)]"
      data-mobile={Platform.isMobile ? "" : undefined}
    >
      {!view.hostsToolbar && (
        <div
          className="zt:@container zt:flex zt:min-h-(--size-4-10) zt:shrink-0 zt:flex-nowrap zt:items-center zt:gap-(--size-2-2) zt:overflow-hidden zt:border-b-(length:--border-width) zt:border-(--table-border-color) zt:ps-(--zt-query-toolbar-inset-start,var(--size-2-1)) zt:pe-(--zt-query-toolbar-inset-end,var(--size-2-1)) zt:group-data-mobile/root:min-h-(--touch-size-l) zt:in-[.print]:hidden"
          role="toolbar"
          aria-labelledby={toolbarName}
        >
          <span id={toolbarName} className="zt:sr-only">
            {m.query_view_toolbar_label()}
          </span>
          {has("view") && <ViewMenu view={view} />}
          <ResultsMenu view={view} find={find} />
          <SortButton view={view} />
          {has("group") && <GroupButton view={view} />}
          {has("filter") && <FilterButton view={view} />}
          {has("properties") && <PropertiesMenu view={view} />}
          {has("search") && <SearchButton view={view} bar={search} />}
          {has("open-file") && <OpenFileButton view={view} />}
          {has("save-as") && <SaveAsButton view={view} />}
        </div>
      )}
      {view.can.search && (
        <>
          <SearchRow view={view} bar={search} />
          <FindRow view={view} bar={find} />
        </>
      )}
      <UnsavedLine view={view} />
      <UnusedNote view={view} />
      {shows === "problem" ? (
        <PaneState>
          <div className="zt:w-full zt:max-w-120">
            <Problems view={view} />
          </div>
        </PaneState>
      ) : (
        <Problems view={view} />
      )}
      <Warnings view={view} />
      {shows === "empty" && (
        <PaneState>
          <NoResults view={view} />
        </PaneState>
      )}
      <div className="zt:[&:not([hidden])]:contents" hidden={shows !== "rows"}>
        <LayoutBody view={view} />
      </div>
    </div>
  );
}
