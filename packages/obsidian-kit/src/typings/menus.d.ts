import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface Notice {
    addButton(text: string, callback: (evt: MouseEvent) => void): this;
    buttonContainerEl: HTMLElement | null;
    /** The notice of the phone's own system, which shows in place of the element. */
    nativeHandle?: { hide(): void } | null;
    showInPage?(): void;
  }
  interface MenuItem {
    setSubmenu(): Menu;
  }
  interface Menu {
    addSections(sections: readonly string[]): this;
    scope: Scope;
  }
  interface Scope {
    handlers?: {
      modifiers: Modifier[] | null;
      key: string | null;
      func: (evt: KeyboardEvent) => boolean | void;
    }[];
    parent?: Scope;
  }
}
