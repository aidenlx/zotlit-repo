import type { PdfEngine, WatchedSource } from "#/core/index.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { App } from "obsidian";
import { TFile } from "obsidian";

import { keymapApp, pressTop } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { mountExtensible } from "#/core/index.ts";
import { PdfEmbed } from "#/obsidian/embed.ts";
import { vaultSource } from "#/obsidian/source.ts";
import { testHost } from "#test/host.ts";
import { bytesSource, linesPdf, pagesPdf, pdfDataUrl } from "#test/pdf.ts";
import { onRender, part, testEngine, until, within } from "#test/reader.ts";

export interface EmbedReport {
  readonly searched: {
    readonly scopesAtRest: number;
    readonly composing: { readonly current: number; readonly open: boolean };
    readonly afterF3: number | undefined;
    readonly open: boolean;
    readonly scopesAfterwards: number;
  };
  readonly painted: { readonly images: number; readonly reports: number };
  readonly unloaded: {
    readonly steps: readonly string[];
    readonly images: number;
    readonly reports: number;
  };
  readonly acquired: {
    readonly steps: readonly string[];
    readonly images: number;
    readonly reports: number;
  };
  readonly tooLarge: {
    readonly images: number;
    readonly reports: number;
    readonly text: string;
  };
}

const HIT = '[data-zpr-part="search-hit"]';
const WORDS = ["Sand on the hill.", "Wet sand.", "Dry sand."];
const line = (text: string) => ({ text, size: 11 });

function staticEmbed(
  engine: PdfEngine,
  record: {
    readonly reports: string[];
    readonly steps: string[];
    readonly loaded?: () => void;
    readonly grownSize?: number;
  },
) {
  const { reports, steps, loaded = () => {}, grownSize } = record;
  const containerEl = document.createElement("div");
  document.body.append(containerEl);
  const file = Object.assign(new TFile(), {
    path: "paper.pdf",
    name: "paper.pdf",
    basename: "paper",
  });
  const pdf = pagesPdf(2);
  file.stat = { size: pdf.byteLength, mtime: 0, ctime: 0 };
  let diskSize = pdf.byteLength;
  const app = Object.assign({} satisfies Partial<App> as App, {
    loadLocalStorage: () => null,
    saveLocalStorage: () => {},
    vault: {
      adapter: {
        stat: async () => {
          const current = diskSize;
          diskSize = grownSize ?? current;
          return { type: "file", size: current, mtime: 0, ctime: 0 };
        },
        getResourcePath: () => pdfDataUrl(pdf),
      },
      on: () => ({}),
      offref: () => {},
    },
  });
  const layer = {
    vaultSource: (vaultFile: TFile): WatchedSource =>
      vaultSource(app, vaultFile, vaultFile.path),
    engine: {
      [Symbol.dispose]: () => {},
      load: async (...args: Parameters<PdfEngine["load"]>) => {
        const document = await engine.load(...args);
        queueMicrotask(loaded);
        return {
          ...document,
          [Symbol.asyncDispose]: () => {
            steps.push("disposed");
            return document[Symbol.asyncDispose]();
          },
        };
      },
    },
    report: (_error: unknown, where: { readonly phase: string }) => {
      reports.push(where.phase);
    },
    t: (key: string) => key,
  } satisfies Partial<ReaderLayer> as ReaderLayer;
  const embed = new PdfEmbed({
    layer,
    context: {
      app,
      containerEl,
      linktext: "paper.pdf",
      sourcePath: "note.md",
      depth: 0,
      displayMode: true,
    },
    file,
    subpath: "#page=2",
  });
  embed.load();
  return { embed, containerEl };
}

async function searchedEmbed(
  engine: PdfEngine,
): Promise<EmbedReport["searched"]> {
  const keys = keymapApp();
  const containerEl = document.createElement("div");
  containerEl.style.cssText = "width: 700px; height: 540px;";
  document.body.append(containerEl);
  const layer = stubService<ReaderLayer>("ReaderLayer", {
    mounts: async () => ({
      mount: ({ element, kind }) => {
        const { reader } = mountExtensible(element, {
          engine,
          source: bytesSource("paper.pdf", linesPdf([WORDS.map(line)])),
          host: testHost(),
          hostContext: null,
          kind,
        });
        return {
          reader,
          [Symbol.dispose]: () => reader[Symbol.dispose](),
        };
      },
      mountSource: () => null,
    }),
    t: (key) => key,
  });
  const embed = new PdfEmbed({
    layer,
    context: {
      app: Object.assign({} satisfies Partial<App> as App, keys, {
        workspace: { scope: keys.scope },
      }),
      containerEl,
      linktext: "paper.pdf",
      sourcePath: "note.md",
      depth: 0,
    },
    file: new TFile(),
    subpath: "",
  });
  embed.load();
  await embed.loadFile();
  const reader = embed.reader!;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const sendFocusIn = () =>
    document.activeElement!.dispatchEvent(
      new FocusEvent("focusin", { bubbles: true }),
    );
  reader.container.focus();
  sendFocusIn();
  const scopesAtRest = keys.scopes.length;
  part(reader, "search").click();
  reader.set({ find: { query: "sand" } });
  await until("the matches", () => reader.root.querySelector(HIT) !== null);
  const hit = reader.root.querySelector<HTMLElement>(HIT)!;
  hit.focus();
  hit.click();
  sendFocusIn();
  const press = (key: string, isComposing = false) =>
    pressTop(keys, { key, isComposing }, document.activeElement!);
  press("F3", true);
  press("Escape", true);
  const during = reader.state.get().find;
  const composing = { current: during.result!.current, open: during.open };
  press("F3");
  const { find } = reader.state.get();
  press("Escape");
  embed.unload();
  containerEl.remove();
  return {
    scopesAtRest,
    composing,
    afterF3: find.result?.current,
    open: reader.state.get().find.open,
    scopesAfterwards: keys.scopes.length,
  };
}

async function pageProto(engine: PdfEngine): Promise<PDFPageProxy> {
  await using probe = await engine.load(bytesSource("probe.pdf", pagesPdf(1)));
  return Object.getPrototypeOf(await probe.page(0)) as PDFPageProxy;
}

export async function run(): Promise<EmbedReport> {
  using engine = testEngine();
  const paintedReports: string[] = [];
  const painted = staticEmbed(engine, {
    reports: paintedReports,
    steps: [],
  });
  await painted.embed.loadFile();
  painted.embed.unload();

  const acquiredSteps: string[] = [];
  const acquiredReports: string[] = [];
  const acquired = staticEmbed(engine, {
    reports: acquiredReports,
    steps: acquiredSteps,
    loaded: () => {
      acquiredSteps.push("loaded");
      acquired.embed.unload();
    },
  });
  await acquired.embed.loadFile();

  const proto = await pageProto(engine);
  const steps: string[] = [];
  const unloadedReports: string[] = [];
  const unloaded = staticEmbed(engine, {
    reports: unloadedReports,
    steps,
  });
  let rendered: Promise<unknown> = Promise.resolve();
  {
    using _rendering = onRender(proto, (task) => {
      task.onError = (error: unknown) => steps.push((error as Error).name);
      rendered = task.promise.then(
        () => steps.push("done"),
        () => {},
      );
      queueMicrotask(() => unloaded.embed.unload());
    });
    await unloaded.embed.loadFile();
    await within("the render task", rendered);
  }
  const tooLargeReports: string[] = [];
  const tooLarge = staticEmbed(engine, {
    reports: tooLargeReports,
    steps: [],
    grownSize: 400 * 1024 * 1024,
  });
  await tooLarge.embed.loadFile();
  return {
    searched: await searchedEmbed(engine),
    tooLarge: {
      images: tooLarge.containerEl.querySelectorAll("img").length,
      reports: tooLargeReports.length,
      text: tooLarge.containerEl.textContent ?? "",
    },
    painted: {
      images: painted.containerEl.querySelectorAll("img").length,
      reports: paintedReports.length,
    },
    unloaded: {
      steps,
      images: unloaded.containerEl.querySelectorAll("img").length,
      reports: unloadedReports.length,
    },
    acquired: {
      steps: acquiredSteps,
      images: acquired.containerEl.querySelectorAll("img").length,
      reports: acquiredReports.length,
    },
  };
}
