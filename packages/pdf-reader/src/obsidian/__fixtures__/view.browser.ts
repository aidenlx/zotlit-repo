import type { DocumentSource, PdfReader } from "#/core/index.ts";
import type { ReaderIntent } from "#/core/types.ts";
import type {
  ReaderLayer,
  ReaderMounts,
  SourceMountRequest,
} from "#/obsidian/layer.ts";
import type { ClosingViewStateResult } from "#/obsidian/private.ts";
import type { ItemView, WorkspaceLeaf } from "obsidian";

import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { SourceResolver } from "@zotlit/reader-api";

import { englishT } from "#/core/english.ts";
import { initialReaderState } from "#/core/state/atoms.ts";
import { displayRows } from "#/core/state/display.ts";
import {
  LOADING_SHOWN_AFTER_MS,
  sourceViewCreator,
} from "#/obsidian/source-view.ts";
import { viewCreator } from "#/obsidian/view.ts";
import { observeFor, within } from "#test/reader.ts";
import { recordWaiter } from "#test/records.ts";

interface MenuReport {
  readonly entries: readonly string[];
  readonly checked: readonly string[];
  readonly asked: readonly ReaderIntent[];
}

export interface ViewStateReport {
  readonly menus: Readonly<Record<"file" | "source", MenuReport>>;
  readonly restored: Record<string, unknown>;
  readonly sameFile: Record<string, unknown>;
  readonly otherFile: Record<string, unknown>;
  readonly source: SourceViewReport;
  readonly restore: RestoreReport;
  readonly reads: ReadsReport;
  readonly navigation: NavigationReport;
  readonly loading: LoadingReport;
}

interface SourceStep {
  readonly title: string;
  readonly header: string | null;
  readonly close: boolean;
  readonly shown: string | null;
  readonly log: readonly string[];
}

export interface SourceViewReport {
  readonly offered: SourceStep;
  readonly kept: SourceStep;
  readonly replaced: SourceStep;
  readonly fresh: SourceStep;
}

function trialLeaf(): WorkspaceLeaf {
  return Object.assign({} satisfies Partial<WorkspaceLeaf> as WorkspaceLeaf, {
    app: { workspace: { requestSaveLayout: () => Promise.resolve() } },
  });
}

function drawingReader(
  members: Partial<PdfReader>,
  { draws = true }: { readonly draws?: boolean } = {},
): PdfReader {
  return {
    ...members,
    on: (event: string, listener: (...args: never[]) => void) => {
      if (draws && event === "page-rendered") queueMicrotask(() => listener());
      return () => {};
    },
    state: {
      get: () => initialReaderState,
      subscribe: () => () => {},
    },
  } satisfies Partial<PdfReader> as PdfReader;
}

function namedSource(name: string): DocumentSource {
  return {
    kind: "ranged",
    key: name,
    name,
    size: 0,
    read: () => Promise.reject(new Error("The trial reads no bytes")),
  };
}

function mounting(
  mountSource: ReaderMounts["mountSource"],
): ReaderLayer["mounts"] {
  return () => Promise.resolve({ mount: () => null, mountSource });
}

async function sourceView(): Promise<SourceViewReport> {
  const offers = new Map<WorkspaceLeaf, DocumentSource>();
  const log: string[] = [];
  const names = new Map<PdfReader, string>();
  const layer = Object.assign(
    {} satisfies Partial<ReaderLayer> as ReaderLayer,
    {
      displayName: "PDF",
      icon: "lucide-file-text",
      t: (key: string) => key,
      claimSource: (leaf: WorkspaceLeaf) => {
        const source = offers.get(leaf) ?? null;
        offers.delete(leaf);
        return (
          source && { kind: "source" as const, value: source, subpath: null }
        );
      },
      mounts: mounting(({ source }) => {
        log.push(`mount:${source.name}`);
        const reader = drawingReader({});
        names.set(reader, source.name);
        return {
          reader,
          setLoading: () => {},
          [Symbol.dispose]: () => {
            log.push(`release:${source.name}`);
          },
        };
      }),
    },
  );
  const create = sourceViewCreator(layer, "trial-pdf-source");
  const leaf = trialLeaf();
  const view = create(leaf);
  const step = async (offer: DocumentSource | null, on = view) => {
    if (offer) offers.set(on.leaf, offer);
    const result: ClosingViewStateResult = { history: false };
    await on.setState({}, result);
    const { reader } = on;
    return {
      title: on.getDisplayText(),
      header: on.titleEl.textContent,
      close: result.close === true,
      shown: reader ? (names.get(reader) ?? null) : null,
      log: log.splice(0),
    };
  };
  const offered = await step(namedSource("first.pdf"));
  const kept = await step(null);
  const replaced = await step(namedSource("second.pdf"));
  const fresh = await step(null, create(trialLeaf()));
  return { offered, kept, replaced, fresh };
}

interface StatusShot {
  readonly phase: string | null;
  readonly reason: string | null;
  readonly role: string | null;
  readonly text: string | null;
  readonly button: string | null;
}

interface Shot {
  readonly title: string;
  readonly shown: string | null;
  readonly status: StatusShot | null;
  readonly log: readonly string[];
}

export interface RestoreReport {
  readonly withResolver: {
    readonly close: boolean;
    readonly before: Shot;
    readonly after: Shot;
    readonly asked: readonly string[];
    readonly state: Record<string, unknown>;
  };
  readonly lateResolver: {
    readonly close: boolean;
    readonly waiting: Shot;
    readonly state: Record<string, unknown>;
    readonly shown: Shot;
  };
  readonly refusing: {
    readonly refused: Shot;
    readonly retried: Shot;
    readonly plainError: Shot;
  };
  readonly states: {
    readonly owned: Record<string, unknown>;
    readonly unowned: Record<string, unknown>;
  };
  readonly closedWhileResolving: {
    readonly aborted: boolean;
    readonly afterLateAnswer: Shot;
  };
  readonly unreadable: { readonly close: boolean; readonly shot: Shot };
}

export interface ReadsReport {
  readonly changed: {
    readonly asked: readonly string[];
    readonly after: Shot;
  };
  readonly changedNoResolver: Shot;
  readonly changedRetry: {
    readonly asked: readonly string[];
    readonly oldReads: number;
    readonly after: Shot;
  };
  readonly failed: {
    readonly stalled: Shot;
    readonly retried: Shot;
    readonly delivered: number | null;
  };
}

const SAVED = {
  owner: "cloud",
  ownerName: "Cloud",
  key: "cloud/K1",
  name: "paper.pdf",
};

function ownedSource(
  name: string,
  read: (offset: number, length: number) => Promise<Uint8Array> = async (
    _offset,
    length,
  ) => new Uint8Array(length),
): DocumentSource {
  return {
    kind: "ranged",
    key: SAVED.key,
    name,
    owner: SAVED.owner,
    ownerName: SAVED.ownerName,
    size: 1024,
    read: (offset, length) => read(offset, length),
  };
}

function rejection(fields: object): Promise<never> {
  return Promise.reject(Object.assign(new Error("trial"), fields));
}

const PLACE = { pageIndex: 2, left: -20, top: 500, zoom: 1.6 } as const;

function restoreHarness(drawing?: { readonly draws: boolean }) {
  const { log: record, logged, step } = recordWaiter();
  const offers = new Map<WorkspaceLeaf, DocumentSource>();
  const resolvers = new Map<string, SourceResolver>();
  const listeners = new Set<() => void>();
  const log: string[] = [];
  const mounts: SourceMountRequest[] = [];
  const names = new Map<PdfReader, string>();
  const layer = Object.assign(
    {} satisfies Partial<ReaderLayer> as ReaderLayer,
    {
      displayName: "PDF",
      icon: "lucide-file-text",
      t: (key: string, vars?: Readonly<Record<string, string>>) =>
        [key, ...Object.values(vars ?? {})].join(":"),
      claimSource: (leaf: WorkspaceLeaf) => {
        const source = offers.get(leaf) ?? null;
        offers.delete(leaf);
        return (
          source && { kind: "source" as const, value: source, subpath: null }
        );
      },
      log: record,
      resolverOf: (owner: string) => resolvers.get(owner) ?? null,
      onResolvers: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      mounts: mounting((request) => {
        const { source, restored, subpath, place } = request;
        mounts.push(request);
        log.push(
          `mount:${source.name}:restored=${restored}:${subpath}${place ? `:place=${Object.values(place).join(",")}` : ""}`,
        );
        const reader = drawingReader(
          {
            position: () => ({
              pageIndex: 2,
              subpath: "#page=3",
              place: PLACE,
            }),
            navigate: (target, by) => {
              log.push(`navigate:${JSON.stringify(target)}:${by}`);
              return Promise.resolve("shown");
            },
          },
          drawing,
        );
        names.set(reader, source.name);
        return {
          reader,
          setLoading: () => {},
          [Symbol.dispose]: () => {
            log.push(`release:${source.name}`);
          },
        };
      }),
    },
  );
  const create = sourceViewCreator(layer, "trial-pdf-source");
  const addResolver = (resolver: SourceResolver) => {
    resolvers.set(resolver.owner, resolver);
    for (const listener of listeners) listener();
  };
  const shot = (view: ReturnType<typeof create>): Shot => {
    const status = view.contentEl.querySelector<HTMLElement>(
      '[data-zpr-part="source-status"]',
    );
    const { reader } = view;
    return {
      title: view.getDisplayText(),
      shown: reader ? (names.get(reader) ?? null) : null,
      status: status && {
        phase: status.dataset.phase ?? null,
        reason: status.dataset.reason ?? null,
        role: status.getAttribute("role"),
        text: status.querySelector("p")?.textContent ?? null,
        button: status.querySelector("button")?.textContent ?? null,
      },
      log: log.splice(0),
    };
  };
  const open = async (state: unknown, offer?: DocumentSource) => {
    const view = create(trialLeaf());
    if (offer) offers.set(view.leaf, offer);
    const result: ClosingViewStateResult = { history: false };
    await view.setState(state, result);
    return { view, close: result.close === true };
  };
  return { addResolver, shot, open, mounts, logged, step };
}

function readFirst(mounts: readonly SourceMountRequest[]): Promise<Uint8Array> {
  const source = mounts[0]?.source;
  if (source?.kind !== "ranged") throw new Error("No ranged source mounted");
  return source.read(0, 8, new AbortController().signal);
}

function click(view: { readonly contentEl: HTMLElement }): void {
  view.contentEl
    .querySelector<HTMLButtonElement>('[data-zpr-part="source-status"] button')
    ?.click();
}

async function restore(): Promise<RestoreReport> {
  const asked: string[] = [];
  const first = restoreHarness();
  const resolved = Promise.withResolvers<DocumentSource>();
  first.addResolver({
    owner: "cloud",
    resolve: (key) => {
      asked.push(key);
      return resolved.promise;
    },
  });
  const opened = await first.open({ source: SAVED });
  const before = first.shot(opened.view);
  const answered = first.step("answered");
  resolved.resolve(ownedSource("paper.pdf"));
  await answered;
  const withResolver = {
    close: opened.close,
    before,
    after: first.shot(opened.view),
    asked,
    state: opened.view.getState(),
  };

  const late = restoreHarness();
  const waitingView = await late.open({ source: SAVED });
  const waiting = late.shot(waitingView.view);
  const waitingState = waitingView.view.getState();
  const lateAnswer = late.step("answered");
  late.addResolver({
    owner: "other",
    resolve: () => Promise.resolve(ownedSource("other.pdf")),
  });
  late.addResolver({
    owner: "cloud",
    resolve: () => Promise.resolve(ownedSource("paper.pdf")),
  });
  await lateAnswer;
  const lateResolver = {
    close: waitingView.close,
    waiting,
    state: waitingState,
    shown: late.shot(waitingView.view),
  };

  const refusals = restoreHarness();
  let answers = 0;
  refusals.addResolver({
    owner: "cloud",
    resolve: () =>
      answers++ === 0
        ? rejection({
            reason: "plan-required",
            message: "Renew ZotLit Cloud to open this PDF.",
          })
        : Promise.resolve(ownedSource("paper.pdf")),
  });
  const refusal = refusals.step("answered");
  const refusedView = (await refusals.open({ source: SAVED })).view;
  await refusal;
  const refused = refusals.shot(refusedView);
  const retry = refusals.step("answered");
  click(refusedView);
  await retry;
  const retried = refusals.shot(refusedView);
  const plain = restoreHarness();
  plain.addResolver({
    owner: "cloud",
    resolve: () => Promise.reject(new Error("TypeError: Failed to fetch")),
  });
  const plainAnswer = plain.step("answered");
  const plainView = (await plain.open({ source: SAVED })).view;
  await plainAnswer;
  const plainError = plain.shot(plainView);

  const states = restoreHarness();
  const owned = (
    await states.open({}, ownedSource("paper.pdf"))
  ).view.getState();
  const unowned = (
    await states.open({}, namedSource("loose.pdf"))
  ).view.getState();

  const closing = restoreHarness();
  const answer = Promise.withResolvers<DocumentSource>();
  let signal: AbortSignal | null = null;
  closing.addResolver({
    owner: "cloud",
    resolve: (_key, given) => {
      signal = given;
      return answer.promise;
    },
  });
  const closingView = (await closing.open({ source: SAVED })).view;
  await closingView.close();
  const dropped = closing.logged(
    "the late answer",
    ({ message }) => message === "A source view dropped a late answer",
  );
  answer.resolve(ownedSource("paper.pdf"));
  await dropped;

  const broken = restoreHarness();
  const brokenView = await broken.open({ source: { owner: 1, key: "k" } });
  const unreadable = {
    close: brokenView.close,
    shot: broken.shot(brokenView.view),
  };

  return {
    unreadable,
    withResolver,
    lateResolver,
    refusing: { refused, retried, plainError },
    states: { owned, unowned },
    closedWhileResolving: {
      aborted: (signal as AbortSignal | null)?.aborted === true,
      afterLateAnswer: closing.shot(closingView),
    },
  };
}

async function reads(): Promise<ReadsReport> {
  const changing = restoreHarness();
  const asked: string[] = [];
  changing.addResolver({
    owner: "cloud",
    resolve: async (key) => {
      asked.push(key);
      return ownedSource("paper-v2.pdf");
    },
  });
  const changingView = (
    await changing.open(
      {},
      ownedSource("paper.pdf", () => rejection({ reason: "changed" })),
    )
  ).view;
  changing.shot(changingView);
  const reasked = changing.step("answered");
  void readFirst(changing.mounts);
  await reasked;
  const changed = { asked, after: changing.shot(changingView) };

  const stranded = restoreHarness();
  let oldReads = 0;
  const strandedView = (
    await stranded.open(
      {},
      ownedSource("paper.pdf", () => {
        oldReads++;
        return rejection({ reason: "changed" });
      }),
    )
  ).view;
  stranded.shot(strandedView);
  const marked = stranded.step("changed");
  void readFirst(stranded.mounts);
  await marked;
  const changedNoResolver = stranded.shot(strandedView);
  const readsBefore = oldReads;
  const retryAsked: string[] = [];
  stranded.addResolver({
    owner: "cloud",
    resolve: async (key) => {
      retryAsked.push(key);
      return ownedSource("paper-v2.pdf");
    },
  });
  const retriedAnswer = stranded.step("answered");
  click(strandedView);
  await retriedAnswer;
  const changedRetry = {
    asked: retryAsked,
    oldReads: oldReads - readsBefore,
    after: stranded.shot(strandedView),
  };

  const failing = restoreHarness();
  let attempts = 0;
  const failingView = (
    await failing.open(
      {},
      ownedSource("paper.pdf", async (_offset, length) => {
        if (attempts++ < 2) return rejection({ reason: "offline" });
        return new Uint8Array(length);
      }),
    )
  ).view;
  failing.shot(failingView);
  const stall = failing.step("stalled");
  const reading = readFirst(failing.mounts);
  await stall;
  const stalled = failing.shot(failingView);
  click(failingView);
  const delivered = (await within("the retried read", reading)).byteLength;
  return {
    changed,
    changedNoResolver,
    changedRetry,
    failed: { stalled, retried: failing.shot(failingView), delivered },
  };
}

export interface NavigationReport {
  readonly navigable: boolean;
  readonly shownPage: Record<string, unknown>;
  readonly movedWhileShown: readonly string[];
  readonly aimedWhileResolving: readonly string[];
  readonly returnedWhileResolving: readonly string[];
  readonly switched: {
    readonly history: boolean;
    readonly asked: readonly string[];
    readonly after: Shot;
    readonly state: Record<string, unknown>;
  };
  readonly stopToOwner: {
    readonly stopped: readonly string[];
    readonly log: readonly string[];
  };
  readonly stopWithNoOwnerStop: readonly string[];
}

const OTHER = { ...SAVED, key: "cloud/K2", name: "other.pdf" };

async function whileResolving(eState: unknown): Promise<readonly string[]> {
  const aiming = restoreHarness();
  const answer = Promise.withResolvers<DocumentSource>();
  aiming.addResolver({ owner: "cloud", resolve: () => answer.promise });
  const aimed = (await aiming.open({ source: SAVED })).view;
  aimed.setEphemeralState(eState);
  const answered = aiming.step("answered");
  answer.resolve(ownedSource("paper.pdf"));
  await answered;
  return aiming.shot(aimed).log;
}

async function navigation(): Promise<NavigationReport> {
  const shown = restoreHarness();
  const asked: string[] = [];
  shown.addResolver({
    owner: "cloud",
    resolve: async (key) => {
      asked.push(key);
      return key === OTHER.key
        ? { ...ownedSource("other.pdf"), key }
        : ownedSource("paper.pdf");
    },
  });
  const answered = shown.step("answered");
  const { view } = await shown.open({ source: SAVED });
  await answered;
  const shownPage = view.getEphemeralState();
  shown.shot(view);
  view.setEphemeralState({ subpath: "#page=2", place: PLACE });
  view.setEphemeralState({ subpath: "#page=2" });
  const movedWhileShown = shown.shot(view).log;
  asked.splice(0);
  const result: ClosingViewStateResult = { history: false };
  const switchedAnswer = shown.step("answered");
  await view.setState({ source: OTHER }, result);
  await switchedAnswer.catch(() => undefined);
  const switched = {
    history: result.history,
    asked,
    after: shown.shot(view),
    state: view.getState(),
  };

  const aimedWhileResolving = await whileResolving({ subpath: "#page=2" });
  const returnedWhileResolving = await whileResolving({
    subpath: "#page=2",
    place: { ...PLACE, pageIndex: 1 },
  });

  const stopping = restoreHarness();
  const stopped: string[] = [];
  stopping.addResolver({
    owner: "cloud",
    resolve: () => new Promise<never>(() => {}),
    stop: (key, on) => {
      stopped.push(`${key}:${on === stoppedView ? "this view" : "another"}`);
    },
  });
  const stoppedView = (await stopping.open({ source: SAVED })).view;
  const detached: string[] = [];
  Object.assign(stoppedView.leaf, { detach: () => detached.push("detach") });
  click(stoppedView);

  const plain = restoreHarness();
  plain.addResolver({
    owner: "cloud",
    resolve: () => new Promise<never>(() => {}),
  });
  const plainView = (await plain.open({ source: SAVED })).view;
  const plainDetached: string[] = [];
  Object.assign(plainView.leaf, {
    detach: () => plainDetached.push("detach"),
  });
  click(plainView);

  return {
    navigable: view.navigation,
    shownPage,
    movedWhileShown,
    aimedWhileResolving,
    returnedWhileResolving,
    switched,
    stopToOwner: { stopped, log: detached },
    stopWithNoOwnerStop: plainDetached,
  };
}

interface CardShot {
  readonly phase: string | null;
  readonly visible: boolean;
}

export interface LoadingReport {
  readonly slowAnswer: {
    readonly opened: CardShot;
    readonly waited: CardShot;
    readonly answered: CardShot;
  };
  readonly fastAnswer: CardShot;
  readonly tryAgain: CardShot;
}

function statusCard({ contentEl }: { readonly contentEl: HTMLElement }) {
  const card = contentEl.querySelector<HTMLElement>(
    '[data-zpr-part="source-status"]',
  );
  if (!card) throw new Error("The view shows no status card");
  return card;
}

function cardShot(view: { readonly contentEl: HTMLElement }): CardShot {
  const card = statusCard(view);
  return { phase: card.dataset.phase ?? null, visible: card.isShown() };
}

async function loading(): Promise<LoadingReport> {
  const slow = restoreHarness({ draws: false });
  const answer = Promise.withResolvers<DocumentSource>();
  slow.addResolver({ owner: "cloud", resolve: () => answer.promise });
  const slowView = (await slow.open({ source: SAVED })).view;
  const opened = cardShot(slowView);
  await observeFor(
    LOADING_SHOWN_AFTER_MS,
    "the view shows its loading card after its delay",
  );
  const waited = cardShot(slowView);
  const slowStep = slow.step("answered");
  answer.resolve(ownedSource("paper.pdf"));
  await slowStep;
  const answered = cardShot(slowView);
  await slowView.close();

  const fast = restoreHarness({ draws: false });
  fast.addResolver({
    owner: "cloud",
    resolve: () => Promise.resolve(ownedSource("paper.pdf")),
  });
  const fastStep = fast.step("answered");
  const fastView = (await fast.open({ source: SAVED })).view;
  await fastStep;
  const fastAnswer = cardShot(fastView);
  await fastView.close();

  const refusing = restoreHarness();
  let asks = 0;
  refusing.addResolver({
    owner: "cloud",
    resolve: () =>
      asks++ === 0
        ? rejection({ reason: "offline" })
        : new Promise<never>(() => {}),
  });
  const refused = refusing.step("answered");
  const refusedView = (await refusing.open({ source: SAVED })).view;
  await refused;
  click(refusedView);
  const tryAgain = cardShot(refusedView);
  await refusedView.close();

  return { slowAnswer: { opened, waited, answered }, fastAnswer, tryAgain };
}

function optionsMenu(view: ItemView): MenuReport {
  const asked: ReaderIntent[] = [];
  const reader = drawingReader({
    displayRows: () =>
      displayRows({
        state: { ...initialReaderState, status: "ready", spread: "none" },
        form: "wide",
        settings: [],
        host: { t: englishT },
        set: (intent) => void asked.push(intent),
      }),
  });
  Object.defineProperty(view, "reader", { value: reader });
  const menu = new Menu();
  view.onPaneMenu(menu as never, "more-options");
  const { items } = menu;
  for (const item of items) item.click();
  return {
    entries: items.map(({ title }) => title),
    checked: items.filter(({ checked }) => checked).map(({ title }) => title),
    asked,
  };
}

export async function run(): Promise<ViewStateReport> {
  const leaf = trialLeaf();
  const view = viewCreator({} as ReaderLayer)(leaf);
  const result = { history: false };
  await view.setState(
    { file: "papers/shared.pdf", kept: { "zotlit-attachment": "SHRDKEY2" } },
    result,
  );
  const restored = view.getState();
  Object.assign(view, { file: { path: "papers/shared.pdf" } });
  await view.setState({ file: "papers/shared.pdf" }, result);
  const sameFile = view.getState();
  await view.setState({ file: "papers/other.pdf" }, result);
  const otherFile = view.getState();
  return {
    menus: {
      file: optionsMenu(viewCreator({} as ReaderLayer)(trialLeaf())),
      source: optionsMenu(
        sourceViewCreator({} as ReaderLayer, "trial-pdf-source")(trialLeaf()),
      ),
    },
    restored,
    sameFile,
    otherFile,
    source: await sourceView(),
    restore: await restore(),
    reads: await reads(),
    navigation: await navigation(),
    loading: await loading(),
  };
}
