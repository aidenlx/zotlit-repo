import type { PdfEngine } from "#/core/index.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { PDFPageProxy } from "#/pdfjs.ts";
import type { App } from "obsidian";
import { TFile } from "obsidian";

import { PdfEmbed } from "#/obsidian/embed.ts";
import { bytesSource, pagesPdf } from "#test/pdf.ts";
import { pause, testEngine } from "#test/reader.ts";

export interface EmbedReport {
  readonly painted: { readonly images: number; readonly reports: number };
  readonly unloaded: {
    readonly steps: readonly string[];
    readonly images: number;
    readonly reports: number;
  };
}

function staticEmbed(engine: PdfEngine, reports: string[], steps: string[]) {
  const containerEl = document.createElement("div");
  document.body.append(containerEl);
  const file = Object.assign(new TFile(), {
    path: "paper.pdf",
    name: "paper.pdf",
    basename: "paper",
  });
  const app = {
    vault: {
      readBinary: async () => pagesPdf(2).slice().buffer,
      on: () => ({}),
      offref: () => {},
    },
  } as unknown as App;
  const layer = {
    engine: {
      load: async (...args: Parameters<PdfEngine["load"]>) => {
        const document = await engine.load(...args);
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
  } as unknown as ReaderLayer;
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

async function pageProto(engine: PdfEngine): Promise<PDFPageProxy> {
  await using probe = await engine.load(bytesSource("probe.pdf", pagesPdf(1)));
  return Object.getPrototypeOf(await probe.page(0)) as PDFPageProxy;
}

export async function run(): Promise<EmbedReport> {
  using engine = testEngine();
  const paintedReports: string[] = [];
  const painted = staticEmbed(engine, paintedReports, []);
  await painted.embed.loadFile();
  painted.embed.unload();

  const proto = await pageProto(engine);
  const render = Object.getOwnPropertyDescriptor(proto, "render")!;
  const steps: string[] = [];
  const unloadedReports: string[] = [];
  const unloaded = staticEmbed(engine, unloadedReports, steps);
  proto.render = function (this: PDFPageProxy, ...args) {
    const task = (render.value as PDFPageProxy["render"]).apply(this, args);
    task.onContinue = () => {};
    task.onError = (error: unknown) => steps.push((error as Error).name);
    task.promise.then(
      () => steps.push("done"),
      () => {},
    );
    queueMicrotask(() => unloaded.embed.unload());
    return task;
  };
  try {
    await unloaded.embed.loadFile();
    await pause(200);
    return {
      painted: {
        images: painted.containerEl.querySelectorAll("img").length,
        reports: paintedReports.length,
      },
      unloaded: {
        steps,
        images: unloaded.containerEl.querySelectorAll("img").length,
        reports: unloadedReports.length,
      },
    };
  } finally {
    Object.defineProperty(proto, "render", render);
  }
}
