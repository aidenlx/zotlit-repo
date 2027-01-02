import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface PlatformInternals {
    hasPhysicalKeyboard: boolean;
    isFoldable?: boolean;
  }
  interface App {
    viewRegistry?: {
      getViewCreatorByType(
        type: string,
      ): ((leaf: WorkspaceLeaf) => View) | undefined;
    };
    embedRegistry?: Partial<EmbedRegistry>;
    /** The bar at the lower edge of a phone. On a computer, there is none. */
    mobileNavbar?: {
      show(): void;
      hide(): void;
      hideNavigation?(): void;
      restoreNavigation?(): void;
    } | null;
    dom: { appContainerEl: HTMLElement };
    metadataTypeManager?: Partial<MetadataTypeManager>;
  }

  interface App {
    appId: string;
    plugins: {
      plugins: Record<string, unknown>;
      manifests: Record<string, PluginManifest>;
      loadManifest(dir: string): Promise<void>;
      /** False when Obsidian could not install it. Obsidian has then said so in a notice. */
      installPlugin(
        repo: string,
        version: string,
        manifest: Pick<PluginManifest, "id" | "name" | "version">,
      ): Promise<boolean>;
      disablePlugin(id: string): Promise<void>;
      enablePlugin(id: string): Promise<boolean>;
      /** Keeps the plugin on after a restart. False when Obsidian could not turn it on. */
      enablePluginAndSave(id: string): Promise<boolean>;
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
