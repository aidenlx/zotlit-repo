import type { PdfReader, ReaderLogRecord } from "#/core/index.ts";
import type { App, ItemView, PluginManifest, WorkspaceLeaf } from "obsidian";

import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { RangedDocumentSource } from "@zotlit/reader-api";

import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { addStyle, installStyles, testEngine, within } from "#test/reader.ts";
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

function pane(): HTMLElement {
  const element = document.createElement("div");
  addStyle(
    element,
    "position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(element);
  return element;
}

async function until<A>(
  label: string,
  read: () => A | null | undefined,
): Promise<A> {
  for (let attempt = 0; attempt < 200; attempt++) {
    const value = read();
    if (value !== null && value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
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

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

interface Trial {
  readonly app: App;
  readonly plugin: TrialPlugin;
  readonly registration: Registration;
  readonly records: readonly ReaderLogRecord[];
}

async function resolverTrial({
  app,
  plugin,
  registration,
  records,
}: Trial): Promise<ResolversReport> {
  const { api } = registration;
  const unhandled: string[] = [];
  const onUnhandled = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    unhandled.push(reason instanceof Error ? reason.message : String(reason));
    event.preventDefault();
  };
  window.addEventListener("unhandledrejection", onUnhandled);
  const restore = async (owner: string) => {
    const leaf = trialLeaf(app, plugin, pane());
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
    await settle();
    return () => shotOf(registration, leaf, rejected);
  };

  api.addSourceResolver({
    owner: "throws",
    resolve: () => {
      throw new Error("sync boom");
    },
  });
  const throws = (await restore("throws"))();

  api.addSourceResolver({
    owner: "null",
    resolve: async () => null as never,
  });
  const answersNull = (await restore("null"))();

  api.addSourceResolver({
    owner: "shapeless",
    resolve: async () => ({ key: "k" }) as never,
  });
  const answersShapeless = (await restore("shapeless"))();

  const lateShot = await restore("late-throw");
  const waiting = lateShot();
  let addError: string | null = null;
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
  await settle();
  const lateThrowing = { waiting, addError, after: lateShot() };

  api.addSourceResolver({
    owner: "never",
    resolve: () => new Promise(() => {}),
  });
  const neverAnswers = (await restore("never"))();

  const firstShot = await restore("late");
  const restoredWaiting = firstShot();
  const asked: string[] = [];
  api.addSourceResolver({
    owner: "late",
    resolve: async (key) => {
      asked.push(key);
      return { ...cloudSource(), owner: "late" };
    },
  });
  const restoredFirst = {
    waiting: restoredWaiting,
    after: await until("the reader of the late resolver", () => {
      const shot = firstShot();
      return shot.reader ? shot : null;
    }),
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

  await settle();
  window.removeEventListener("unhandledrejection", onUnhandled);
  return {
    throws,
    answersNull,
    answersShapeless,
    lateThrowing,
    neverAnswers,
    restoredFirst,
    sameOwner: { asked: stackAsked, afterBoth },
    unhandled,
    refusals: records
      .filter(({ message }) => message === "The resolver gave no source")
      .map(({ fields }) => fields),
  };
}

export async function run(): Promise<RestoreTrialReport> {
  setMockPlatform({ isMacOS: false, isDesktopApp: true });
  installStyles();
  const icons = document.createElement("style");
  icons.textContent = "svg { width: 16px; height: 16px; }";
  document.head.append(icons);
  const app = trialApp();
  const manifest = { id: "trial", version: "9.9.9-trial" } as PluginManifest;
  const plugin = new TrialPlugin(app, manifest);
  plugin.load();
  const restored: boolean[] = [];
  const records: ReaderLogRecord[] = [];
  const registration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: testEngine(),
    log: (record) => records.push(record),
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

  const firstPane = pane();
  const firstLeaf = trialLeaf(app, plugin, firstPane);
  Object.assign(app.workspace, { getLeaf: () => firstLeaf });
  await api.openSource(cloudSource());
  const first = registration.readerOf(firstLeaf.view);
  if (!first) throw new Error("openSource showed no reader");
  await within("first ready", first.whenReady());
  await first.navigate({ pageIndex: 4 });
  await until(
    "the kept position",
    () =>
      JSON.stringify(app.loadLocalStorage("trial-pdf:positions")).includes(
        '"pageIndex":4',
      ) || null,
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
  const secondPane = pane();
  const secondLeaf = trialLeaf(app, plugin, secondPane);
  await secondLeaf.setViewState({ type: "trial-pdf-source", state: saved });
  const second: PdfReader = await until("the restored reader", () =>
    registration.readerOf(secondLeaf.view),
  );
  await within("restored ready", second.whenReady());
  await within("restored settled", second.settled());
  const after = {
    status: second.state.get().status,
    pageIndex: second.state.get().pageIndex,
    title: secondLeaf.view.getDisplayText(),
    resolved,
    restored: [...restored],
  };
  const resolvers = await resolverTrial({
    app,
    plugin,
    registration,
    records,
  });
  plugin.unload();
  secondPane.remove();
  return { saved, before, after, resolvers };
}
