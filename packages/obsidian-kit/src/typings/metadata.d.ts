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
        /** Enter and Escape call this. The input ends its edit when it loses the focus. */
        blur(): void;
        /** The edit ended with another value: an ISO 8601 text, or an empty one. */
        onChange(value: string): void;
        /** The edit ended with the same value. */
        onFinishUnchanged(): void;
      },
    ): {
      onFocus(): void;
      /** Closes the calendar or the time picker, and ends the edit. */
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
