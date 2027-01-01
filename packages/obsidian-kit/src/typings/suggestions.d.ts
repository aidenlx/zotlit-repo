import "obsidian";

// Maintained ZotLit subset of Obsidian internals. Credit: the Obsidian team.
// Source/version: Obsidian 1.16.2; see README.md for source locations and guards.

declare module "obsidian" {
  interface PopoverSuggest<T> {
    suggestEl: HTMLElement;
    suggestions?: {
      forceSetSelectedItem?(at: number, event: Event | null): void;
    };
  }
  interface SuggestModal<T> {
    chooser: { values: T[] | null; renderSuggestions(): void };
    onSelectedChange?(value: T, evt: MouseEvent | KeyboardEvent | null): void;
  }
  interface EditorSuggest<T> {
    suggestions: {
      useSelectedItem(evt: KeyboardEvent | MouseEvent): void;
      values: T[] | null;
      renderSuggestions(): void;
    };
    onSelectedChange?(value: T, evt: MouseEvent | KeyboardEvent | null): void;
    isOpen: boolean;
    trigger(editor: Editor, file: TFile | null, force: boolean): boolean;
  }
  enum PopoverState {
    Showing = 0,
    Shown = 1,
    Hiding = 2,
    Hidden = 3,
  }
  interface HoverPopover {
    parent: HoverParent;
    popover: {
      /** Places the popover against a box, with the gap, height limit and alignment of the last `position()`. */
      reposition(
        box: Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">,
      ): void;
    };
    targetEl: HTMLElement | null;
    onTarget: boolean;
    isFocused: boolean;
    setIsFocused(focused: boolean): void;
    timer: number;
    onMouseIn: (event: MouseEvent) => void;
    onMouseOut: (event: MouseEvent) => void;
    /** Whether the pointer or the focus keeps this popover open, apart from its child popovers. */
    shouldShowSelf(): boolean;
    transition(): void;
    show(): void;
    position(): void;
    hide(): void;
    watchResize(el: HTMLElement): void;
    staticPos: Point | null;
  }
}
