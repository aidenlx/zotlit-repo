import type {
  App,
  Component,
  DataAdapter,
  TFile,
  ViewStateResult,
} from "obsidian";

export interface EmbedContext {
  readonly app: App;
  readonly containerEl: HTMLElement;
  readonly linktext: string;
  readonly sourcePath: string;
  readonly depth: number;
  readonly displayMode?: boolean;
}

export interface EmbedComponent extends Component {
  loadFile(): Promise<void>;
}

export type EmbedCreator = (
  context: EmbedContext,
  file: TFile,
  subpath: string,
) => EmbedComponent | null;

export interface ViewRegistry {
  readonly typeByExtension: Readonly<Record<string, string>>;
  registerExtensions(extensions: readonly string[], viewType: string): void;
  unregisterExtensions(extensions: readonly string[]): void;
}

export interface EmbedRegistry {
  readonly embedByExtension: Readonly<Record<string, EmbedCreator>>;
  registerExtension(extension: string, creator: EmbedCreator): void;
  unregisterExtension(extension: string): void;
}

export interface ClosingViewStateResult extends ViewStateResult {
  close?: boolean;
}

export interface PluginApp extends App {
  readonly plugins: { readonly plugins: Readonly<Record<string, unknown>> };
}

export interface ElectronWindow extends Window {
  readonly electron?: {
    readonly remote: {
      getCurrentWebContents(): { showDefinitionForSelection(): void };
    };
  };
}

/** Obsidian's desktop FileSystemAdapter keeps Node's `fs/promises` as `fsPromises`; the Mobile adapter has neither member. */
export interface NodeVaultAdapter extends DataAdapter {
  readonly fsPromises: {
    open(path: string, flags: "r"): Promise<NodeFileHandle>;
  };
  getFullPath(normalizedPath: string): string;
  /** Stats the file again, and reports a change as the vault's `modify`. */
  reconcileInternalFile?(normalizedPath: string): Promise<void>;
}

export interface NodeFileHandle {
  stat(): Promise<{ readonly size: number; readonly mtimeMs: number }>;
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>;
  close(): Promise<void>;
}
