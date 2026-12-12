import type { PdfReader, RangedDocumentSource } from "#/core/index.ts";
import type { PdfReaderRegistration } from "#/obsidian/register.ts";
import type { App, PluginManifest, View, WorkspaceLeaf } from "obsidian";

import { setMockPlatform } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";

import { registerPdfReader } from "#/obsidian/register.ts";
import { fixturePdf } from "#test/fixtures.ts";
import {
  addStyle,
  installStyles,
  observeFor,
  testEngine,
} from "#test/reader.ts";
import { TrialPlugin, trialApp, trialLeaf } from "#test/trial-host.ts";

const NAVIGATION = fixturePdf("pdf-reader/navigation.pdf");
const SETTLE_MS = 3000;
const HIDDEN_MS = 1000;

type Outcome = "ready" | "waiting";

export interface OpenTabReport {
  readonly activeHidden: {
    readonly outcome: Outcome;
    readonly shown: boolean;
    readonly read: boolean;
  };
  readonly background: {
    readonly readWhileHidden: boolean;
    readonly shownByOpen: boolean;
    readonly outcome: Outcome;
  };
}

interface Tab {
  readonly host: HTMLElement;
  readonly leaf: WorkspaceLeaf;
  readonly shown: () => boolean;
}

function hiddenTab(app: App, plugin: TrialPlugin): Tab {
  const host = document.createElement("div");
  addStyle(
    host,
    "display: none; position: fixed; top: 0; left: 0; width: 600px; height: 400px;",
  );
  document.body.append(host);
  return {
    host,
    leaf: trialLeaf(app, plugin, host),
    shown: () => host.style.display !== "none",
  };
}

function counted(key: string): RangedDocumentSource & {
  readonly reads: () => number;
} {
  let reads = 0;
  return {
    kind: "ranged",
    key,
    name: "navigation.pdf",
    size: NAVIGATION.length,
    read: async (offset, length) => {
      reads++;
      return NAVIGATION.slice(offset, offset + length);
    },
    reads: () => reads,
  };
}

async function readerIn(
  registration: PdfReaderRegistration,
  leaf: WorkspaceLeaf,
): Promise<PdfReader | null> {
  for (let tries = 0; tries < 100; tries++) {
    const reader = registration.readerOf(leaf.view);
    if (reader) return reader;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return null;
}

async function settle(reader: PdfReader | null): Promise<Outcome> {
  if (!reader) return "waiting";
  return Promise.race([
    reader.whenReady().then((document) => (document ? "ready" : "waiting")),
    new Promise<Outcome>((resolve) =>
      setTimeout(() => resolve("waiting"), SETTLE_MS),
    ),
  ]);
}

/**
 * Obsidian leaves the workspace's active leaf behind a tab that it shows when
 * revealLeaf showed that other tab, and getLeaf(false) gives that active
 * leaf. The first open goes into such a leaf; the second is a background open
 * into a tab that Obsidian does not show, as a tab restored at start.
 */
export async function run(): Promise<OpenTabReport> {
  setMockPlatform({ isMacOS: false, isDesktopApp: true });
  installStyles();
  const app = trialApp();
  const manifest = { id: "trial", version: "9.9.9-trial" } as PluginManifest;
  const plugin = new TrialPlugin(app, manifest);
  plugin.load();
  const registration = registerPdfReader(plugin, {
    viewType: "trial-pdf",
    engine: testEngine(),
  });
  const { api } = registration;

  const behind = hiddenTab(app, plugin);
  const pending = counted("cloud/behind.pdf");
  const activeView = { leaf: behind.leaf } satisfies Partial<View> as View;
  Object.assign(app.workspace, {
    getLeaf: () => behind.leaf,
    getActiveViewOfType: () => activeView,
    revealLeaf: async (leaf: WorkspaceLeaf) => {
      if (leaf === behind.leaf) behind.host.style.display = "";
    },
  });
  api.addSourceResolver({ owner: "cloud", resolve: async () => pending });
  await api.openPending({
    key: pending.key,
    name: pending.name,
    owner: "cloud",
  });
  const activeHidden = {
    outcome: await settle(await readerIn(registration, behind.leaf)),
    shown: behind.shown(),
    read: pending.reads() > 0,
  };

  const restored = hiddenTab(app, plugin);
  const source = counted("shelf.pdf");
  let shownByOpen = false;
  Object.assign(app.workspace, {
    getLeaf: () => restored.leaf,
    getActiveViewOfType: () => null,
    revealLeaf: async () => {
      shownByOpen = true;
    },
  });
  await registration.openSource(source, { active: false });
  const reader = await readerIn(registration, restored.leaf);
  await observeFor(HIDDEN_MS, "a background open reads nothing while hidden");
  const readWhileHidden = source.reads() > 0;
  restored.host.style.display = "";
  const background = {
    readWhileHidden,
    shownByOpen,
    outcome: await settle(reader),
  };

  return { activeHidden, background };
}
