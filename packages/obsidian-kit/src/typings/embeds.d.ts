import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.15.1; see README.md for source locations and guards.

declare module "obsidian" {
  interface EmbedRegistry {
    /** Rejects an extension that is already registered. */
    registerExtension(extension: string, creator: EmbedCreator): void;
    unregisterExtension(extension: string): void;
    isExtensionRegistered(extension: string): boolean;
  }
  interface EmbedContext {
    app: App;
    containerEl: HTMLElement;
    linktext: string;
    sourcePath: string;
    /** Obsidian stops nesting after depth five. */
    depth: number;
    displayMode?: boolean;
  }
  interface EmbedComponent extends Component {
    /** Obsidian calls it after it attaches the component. */
    loadFile(): Promise<void> | void;
  }
  /** `null` gives the native file card. `subpath` is empty when the link has none. */
  type EmbedCreator = (
    context: EmbedContext,
    file: TFile,
    subpath: string,
  ) => EmbedComponent | null;
}
