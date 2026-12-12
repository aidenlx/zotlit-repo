import type { ReaderPlace } from "#test/reader.ts";
import type { App, ItemView, PluginManifest, WorkspaceLeaf } from "obsidian";

import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { RangedDocumentSource } from "@zotlit/reader-api";

import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import {
  addStyle,
  installStyles,
  placeOf,
  scrollHandled,
  stateWhere,
  testEngine,
  within,
} from "#test/reader.ts";
import { recordWaiter } from "#test/records.ts";
import { TrialPlugin, trialApp, trialLeaf } from "#test/trial-host.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");

export interface TabShot {
  readonly open: boolean;
  readonly rejected: string | null;
  readonly title: string | null;
  readonly status: {
    readonly phase: string | null;
    readonly text: string | null;
  } | null;
  readonly reader: boolean;
}

export interface ResolversReport {
  readonly throws: TabShot;
  readonly answersNull: TabShot;
  readonly answersShapeless: TabShot;
  readonly lateThrowing: {
    readonly waiting: TabShot;
    readonly addError: string | null;
    readonly after: TabShot;
  };
  readonly neverAnswers: TabShot;
  readonly restoredFirst: {
    readonly waiting: TabShot;
    readonly after: TabShot;
    readonly asked: readonly string[];
  };
  readonly sameOwner: {
    readonly asked: readonly string[];
    readonly afterBoth: TabShot;
  };
  readonly unhandled: readonly string[];
  readonly refusals: readonly Readonly<Record<string, unknown>>[];
}

export interface HistoryReport {
  readonly entry: Record<string, unknown>;
  readonly left: ReaderPlace;
  readonly returned: ReaderPlace;
}

export interface RestoreTrialReport {
  readonly saved: Record<string, unknown>;
  readonly before: { readonly pageIndex: number };
  readonly after: {
    readonly status: string;
    readonly pageIndex: number;
    readonly title: string;
    readonly resolved: readonly string[];
    readonly restored: readonly boolean[];
  };
  readonly history: HistoryReport;
  readonly resolvers: ResolversReport;
}

function cloudSource(): RangedDocumentSource {
  return {
    kind: "ranged",
    key: "cloud/navigation.pdf",
    name: "navigation.pdf",
    owner: "cloud",
    ownerName: "Cloud",
    size: NAVIGATION.length,
    read: async (offset, length) => NAVIGATION.slice(offset, offset + length),
  };
}

function pane(stack: DisposableStack): HTMLElement {
  const element = document.createElement("div");
  addStyle(
    element,
    "position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(element);
  stack.defer(() => element.remove());
  return element;
}

async function until<A>(
  label: string,
  read: () => A,
  holds: (value: A) => boolean,
): Promise<A> {
  let value = read();
  for (let attempt = 0; attempt < 200 && !holds(value); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    value = read();
  }
  if (!holds(value))
    throw new Error(
      `${label} did not hold; last read ${JSON.stringify(value)}`,
    );
  return value;
}

type Registration = ReturnType<typeof registerPdfReader>;

function shotOf(
  registration: Registration,
  leaf: WorkspaceLeaf,
  rejected: string | null,
): TabShot {
  const view = (leaf.view ?? null) as ItemView | null;
  const status = view?.contentEl.querySelector<HTMLElement>(
    '[data-zpr-part="source-status"]',
  );
  return {
    open: view !== null,
    rejected,
    title: view?.getDisplayText() ?? null,
    status: status
      ? {
          phase: status.dataset.phase ?? null,
          text: status.querySelector("p")?.textContent ?? null,
        }
      : null,
    reader: registration.readerOf(view) !== null,
  };
}

interface Trial {
  readonly app: App;
  readonly plugin: TrialPlugin;
  readonly registration: Registration;
  readonly waiter: ReturnType<typeof recordWaiter>;
  readonly stack: DisposableStack;
}

async function resolverTrial({
  app,
  plugin,
  registration,
  waiter,
  stack,
}: Trial): Promise<ResolversReport> {
  const { api } = registration;
  const unhandled: string[] = [];
  const last = new Error("the last unhandled rejection");
  const reported = Promise.withResolvers<void>();
  const onUnhandled = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    event.preventDefault();
    if (reason === last) {
      reported.resolve();
      return;
    }
    unhandled.push(reason instanceof Error ? reason.message : String(reason));
  };
  window.addEventListener("unhandledrejection", onUnhandled);
  stack.defer(() =>
    window.removeEventListener("unhandledrejection", onUnhandled),
  );
  const restore = async (owner: string) => {
    const leaf = trialLeaf(app, plugin, pane(stack));
    let rejected: string | null = null;
    await leaf
      .setViewState({
        type: "trial-pdf-source",
        state: {
          source: { owner, ownerName: "Trial", key: "k", name: "n.pdf" },
        },
      })
      .catch((error: unknown) => {
        rejected = error instanceof Error ? error.message : String(error);
      });
    return () => shotOf(registration, leaf, rejected);
  };
  const answered = async (owner: string) => {
    const answer = waiter.step("answered");
    const shot = await restore(owner);
    await answer;
    return shot;
  };

  api.addSourceResolver({
    owner: "throws",
    resolve: () => {
      throw new Error("sync boom");
    },
  });
  const throws = (await answered("throws"))();

  api.addSourceResolver({
    owner: "null",
    resolve: async () => null as never,
  });
  const answersNull = (await answered("null"))();

  api.addSourceResolver({
    owner: "shapeless",
    resolve: async () => ({ key: "k" }) as never,
  });
  const answersShapeless = (await answered("shapeless"))();

  const lateShot = await restore("late-throw");
  const waiting = lateShot();
  let addError: string | null = null;
  const lateAnswer = waiter.step("answered");
  try {
    api.addSourceResolver({
      owner: "late-throw",
      resolve: () => {
        throw new Error("late boom");
      },
    });
  } catch (error) {
    addError = error instanceof Error ? error.message : String(error);
  }
  await lateAnswer;
  const lateThrowing = { waiting, addError, after: lateShot() };

  api.addSourceResolver({
    owner: "never",
    resolve: () => new Promise(() => {}),
  });
  const neverAnswers = (await restore("never"))();

  const firstShot = await restore("late");
  const restoredWaiting = firstShot();
  const asked: string[] = [];
  const firstAnswer = waiter.step("answered");
  api.addSourceResolver({
    owner: "late",
    resolve: async (key) => {
      asked.push(key);
      return { ...cloudSource(), owner: "late" };
    },
  });
  await firstAnswer;
  for (let tries = 0; tries < 250 && firstShot().status !== null; tries++)
    await new Promise((resolve) => setTimeout(resolve, 20));
  const restoredFirst = {
    waiting: restoredWaiting,
    after: firstShot(),
    asked,
  };

  const stackAsked: string[] = [];
  const stacked = (name: string) => ({
    owner: "stack",
    resolve: () => {
      stackAsked.push(name);
      return new Promise<never>(() => {});
    },
  });
  const removeFirst = api.addSourceResolver(stacked("first"));
  const removeSecond = api.addSourceResolver(stacked("second"));
  await restore("stack");
  removeSecond();
  await restore("stack");
  removeFirst();
  const afterBoth = (await restore("stack"))();

  void Promise.reject(last);
  await within("the reports of unhandled rejections", reported.promise);
  return {
    throws,
    answersNull,
    answersShapeless,
    lateThrowing,
    neverAnswers,
    restoredFirst,
    sameOwner: { asked: stackAsked, afterBoth },
    unhandled,
    refusals: waiter.records
      .filter(({ message }) => message === "The resolver gave no source")
      .map(({ fields }) => fields),
  };
}

async function history({
  app,
  plugin,
  registration,
  waiter,
  stack,
}: Trial): Promise<HistoryReport> {
  const leaf = trialLeaf(app, plugin, pane(stack));
  Object.assign(app.workspace, { getLeaf: () => leaf });
  await registration.api.openSource(cloudSource());
  const reader = registration.readerOf(leaf.view);
  if (!reader) throw new Error("openSource showed no reader");
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.set({ zoom: 1.6 });
  await within(
    "zoom",
    stateWhere(reader, ({ scale }) => scale === 1.6),
  );
  await reader.navigate({ pageIndex: 1 });
  await within("settled", reader.settled());
  const handled = scrollHandled(reader.container);
  reader.container.scrollTop += 120;
  await within("the scroll", handled);
  const left = placeOf(reader);
  const view = leaf.view as ItemView;
  const state = view.getState();
  const entry = view.getEphemeralState();
  await view.close();

  const forward = trialLeaf(app, plugin, pane(stack));
  const answer = waiter.step("answered");
  await forward.setViewState({ type: "trial-pdf-source", state }, entry);
  await answer;
  const returned = registration.readerOf(forward.view);
  if (!returned) throw new Error("Forward showed no reader");
  await within("returned ready", returned.whenReady());
  await within("returned settled", returned.settled());
  return { entry, left, returned: placeOf(returned) };
}

export async function run(): Promise<RestoreTrialReport> {
  setMockPlatform({ isMacOS: false, isDesktopApp: true });
  installStyles();
  const icons = document.createElement("style");
  icons.textContent = "svg { width: 16px; height: 16px; }";
  document.head.append(icons);
  using stack = new DisposableStack();
  const app = trialApp();
  const manifest = { id: "trial", version: "9.9.9-trial" } as PluginManifest;
  const plugin = new TrialPlugin(app, manifest);
  plugin.load();
  stack.defer(() => plugin.unload());
  const restored: boolean[] = [];
  const waiter = recordWaiter();
  const registration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: testEngine(),
    log: waiter.log,
    extensions: [
      {
        id: "probe",
        attachSource: ({ host }) => {
          restored.push(host.restored);
        },
      },
    ],
  });
  const { api } = registration;

  const firstPane = pane(stack);
  const firstLeaf = trialLeaf(app, plugin, firstPane);
  Object.assign(app.workspace, { getLeaf: () => firstLeaf });
  await api.openSource(cloudSource());
  const first = registration.readerOf(firstLeaf.view);
  if (!first) throw new Error("openSource showed no reader");
  await within("first ready", first.whenReady());
  await first.navigate({ pageIndex: 4 });
  await until(
    "the kept position",
    () => JSON.stringify(app.loadLocalStorage("trial-pdf:positions")),
    (positions) => positions.includes('"pageIndex":4'),
  );
  const before = { pageIndex: first.state.get().pageIndex };
  const saved = firstLeaf.view.getState();
  await (firstLeaf.view as ItemView).close();
  firstPane.remove();

  const resolved: string[] = [];
  api.addSourceResolver({
    owner: "cloud",
    resolve: async (key) => {
      resolved.push(key);
      return cloudSource();
    },
  });
  const secondLeaf = trialLeaf(app, plugin, pane(stack));
  const secondAnswer = waiter.step("answered");
  await secondLeaf.setViewState({ type: "trial-pdf-source", state: saved });
  await secondAnswer;
  const second = registration.readerOf(secondLeaf.view);
  if (!second) throw new Error("The resolver's answer showed no reader");
  await within("restored ready", second.whenReady());
  await within("restored settled", second.settled());
  const after = {
    status: second.state.get().status,
    pageIndex: second.state.get().pageIndex,
    title: secondLeaf.view.getDisplayText(),
    resolved: [...resolved],
    restored: [...restored],
  };
  await (secondLeaf.view as ItemView).close();
  const trial = { app, plugin, registration, waiter, stack };
  const back = await history(trial);
  const resolvers = await resolverTrial(trial);
  return { saved, before, after, history: back, resolvers };
}
