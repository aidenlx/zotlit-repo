import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface MetadataCache {
    onCleanCache(callback: () => void): void;
    /** The paths that a Graph render can use. */
    getCachedFiles?(): string[];
    /** The distinct texts that Obsidian suggests for one Property, list entries included; it leaves out blank, multi-line and long texts. */
    getFrontmatterPropertyValuesForKey?(key: string): string[];
    /** The count of each hashtag. */
    getTags?(): Record<string, number>;
  }
  interface DatePropertyWidget {
    render(
      containerEl: HTMLElement,
      value: string | null,
      ctx: {
        app: App;
        /** Enter and Escape call this. The caller must take the focus away, which ends the edit. */
        blur(): void;
        /** Runs only when the edit ends, with an ISO 8601 text or an empty text. */
        onChange(value: string): void;
        onFinishUnchanged(): void;
      },
    ): {
      onFocus(): void;
      /** Does nothing when no calendar or time picker is open. */
      finishPopoverEdit(): void;
    };
  }
  interface MetadataTypeManager {
    /** Takes the name in any case. */
    getAssignedWidget(name: string): string | null;
    getWidget(type: "date" | "datetime"): DatePropertyWidget;
    /** Gives the changed name in lowercase. */
    on(event: "changed", callback: (name: string) => void): EventRef;
    offref(ref: EventRef): void;
  }
}
