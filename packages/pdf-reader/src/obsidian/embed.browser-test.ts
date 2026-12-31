import type { PdfEngine, PdfReader, WatchedSource } from "#/core/index.ts";
import type { ReaderLayer, ReaderMounts } from "#/obsidian/layer.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { App } from "obsidian";
import { TFile } from "obsidian";

import { PdfEmbed } from "#/obsidian/embed.ts";
import { vaultSource } from "#/obsidian/source.ts";
import { bytesSource, pagesPdf, pdfDataUrl } from "#test/pdf.ts";
import {
  installStyles,
  mountFixture,
  onRender,
  testEngine,
  within,
} from "#test/reader.ts";

export interface EmbedReport {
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
  readonly putBackAtOnce: { readonly before: number; readonly after: number };
}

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

async function putBackAtOnce(
  engine: PdfEngine,
): Promise<EmbedReport["putBackAtOnce"]> {
  installStyles();
  using mounted = mountFixture(engine, {
    source: bytesSource("paper.pdf", pagesPdf(4)),
    kind: "embed",
    subpath: "#page=3",
  });
  const { reader, element: containerEl } = mounted;
  const note = createDiv({ cls: "markdown-preview-sizer" });
  const section = note.createDiv();
  document.body.append(note);
  section.append(containerEl);
  let inserted = () => {};
  containerEl.onNodeInserted = (listener) => {
    inserted = listener;
    return () => {};
  };
  const told = Promise.withResolvers<void>();
  const mounts: ReaderMounts = {
    mount: () => ({
      reader: Object.assign(Object.create(reader) as PdfReader, {
        reattached: () => {
          reader.reattached();
          told.resolve();
        },
      }),
      [Symbol.dispose]: () => {},
    }),
    mountSource: () => null,
  };
  const embed = new PdfEmbed({
    layer: {
      mounts: async () => mounts,
      t: (key: string) => key,
    } satisfies Partial<ReaderLayer> as ReaderLayer,
    context: {
      app: {} satisfies Partial<App> as App,
      containerEl,
      linktext: "paper.pdf",
      sourcePath: "note.md",
      depth: 0,
    },
    file: new TFile(),
    subpath: "#page=3",
  });
  embed.load();
  await embed.loadFile();
  inserted();
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  const before = reader.container.scrollTop;
  section.remove();
  note.append(section);
  await within("the reader hears that it is back", told.promise);
  const after = reader.container.scrollTop;
  embed.unload();
  note.remove();
  return { before, after };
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
    putBackAtOnce: await putBackAtOnce(engine),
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
