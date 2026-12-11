import type { PdfReader } from "#/core/index.ts";
import type { PluginManifest, ItemView } from "obsidian";

import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { RangedDocumentSource } from "@zotlit/reader-api";

import {
  TrialPlugin,
  trialApp,
  trialLeaf,
} from "#/obsidian/api.browser-test.ts";
import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import { addStyle, installStyles, testEngine, within } from "#test/reader.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");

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
}

function cloudSource(): RangedDocumentSource {
  return {
    kind: "ranged",
    key: "cloud/navigation.pdf",
    name: "navigation.pdf",
    owner: "cloud",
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
  const registration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: testEngine(),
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
    restored,
  };
  plugin.unload();
  secondPane.remove();
  return { saved, before, after };
}
