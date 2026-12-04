import type { ReaderLayer } from "#/obsidian/layer.ts";
import type { WorkspaceLeaf } from "obsidian";

import { viewCreator } from "#/obsidian/view.ts";

export interface ViewStateReport {
  readonly restored: Record<string, unknown>;
  readonly sameFile: Record<string, unknown>;
  readonly otherFile: Record<string, unknown>;
}

export async function run(): Promise<ViewStateReport> {
  const leaf = Object.assign(
    {} satisfies Partial<WorkspaceLeaf> as WorkspaceLeaf,
    { app: { workspace: { requestSaveLayout: () => Promise.resolve() } } },
  );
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
  return { restored, sameFile, otherFile };
}
