import type { DocumentSource, PdfReader } from "#/core/index.ts";
import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { ClosingViewStateResult } from "#/obsidian/private.ts";
import type { WorkspaceLeaf } from "obsidian";

import { sourceViewCreator, viewCreator } from "#/obsidian/view.ts";

export interface ViewStateReport {
  readonly restored: Record<string, unknown>;
  readonly sameFile: Record<string, unknown>;
  readonly otherFile: Record<string, unknown>;
  readonly source: SourceViewReport;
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

function namedSource(name: string): DocumentSource {
  return {
    kind: "ranged",
    key: name,
    name,
    size: 0,
    read: () => Promise.reject(new Error("The trial reads no bytes")),
  };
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
      claimSource: (leaf: WorkspaceLeaf) => {
        const source = offers.get(leaf) ?? null;
        offers.delete(leaf);
        return source;
      },
      mountSource: (_element: HTMLElement, source: DocumentSource) => {
        log.push(`mount:${source.name}`);
        const reader = {} satisfies Partial<PdfReader> as PdfReader;
        names.set(reader, source.name);
        return {
          reader,
          [Symbol.dispose]: () => {
            log.push(`release:${source.name}`);
          },
        };
      },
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
  return { restored, sameFile, otherFile, source: await sourceView() };
}
