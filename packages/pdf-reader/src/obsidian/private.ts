import type {
  App,
  Component,
  Scope,
  TFile,
  ViewStateResult,
  Workspace,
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

export interface ScopedWorkspace extends Workspace {
  /** Asks the active view first, then the app. */
  readonly scope: Scope;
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
