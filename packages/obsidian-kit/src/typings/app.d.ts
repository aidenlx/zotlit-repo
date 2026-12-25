import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface PlatformInternals {
    hasPhysicalKeyboard: boolean;
  }
  interface App {
    viewRegistry?: {
      getViewCreatorByType(
        type: string,
      ): ((leaf: WorkspaceLeaf) => View) | undefined;
    };
    embedRegistry?: Partial<EmbedRegistry>;
    metadataTypeManager?: Partial<MetadataTypeManager>;
  }

  interface App {
    appId: string;
    plugins: {
      plugins: Record<string, unknown>;
      manifests: Record<string, PluginManifest>;
      loadManifest(dir: string): Promise<void>;
      on(name: "changed", callback: () => unknown): EventRef;
      offref(ref: EventRef): void;
    };
    internalPlugins: {
      getEnabledPluginById(id: string): unknown;
    };
    setting: SettingsModal;
    commands: {
      executeCommandById(id: string): boolean;
      editorCommands: Record<string, Command>;
    };
    hotkeyManager: {
      getHotkeys(id: string): ExtendedHotkey[] | undefined;
      getDefaultHotkeys(id: string): ExtendedHotkey[] | undefined;
      printHotkeyForCommand(id: string): string;
    };
  }
  interface ExtendedHotkey extends Hotkey {
    code?: string;
  }
}
