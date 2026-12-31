import type { App, HoverParent, Modifier } from "obsidian";
import { PopoverState, Scope } from "obsidian";

import { composing } from "@zotlit/ui/ime.ts";

import { BackStep } from "./back-step.ts";
import { HoverPopover } from "./hover-popover.ts";
import { observeResize } from "./observe-resize.ts";
import { Platform } from "./platform.ts";

export interface PageKey {
  readonly modifiers: Modifier[];
  readonly key: string;
}

export interface PopoverArea {
  /** The popover stands in the window of this element, and gives the focus back to it. */
  readonly owner: HTMLElement;
  rect(): Pick<DOMRect, "left" | "bottom">;
}

export interface PopoverPlacement {
  /** Runs each time after Obsidian placed the popover. */
  readonly place: (hoverEl: HTMLElement) => void;
  readonly resizeTargets?: readonly Element[];
  readonly followsScroll?: boolean;
}

export type PopoverCloseReason = "escape" | "back" | "outside";

export interface PinnedHoverPopoverOptions {
  readonly app: App;
  readonly parent: HoverParent;
  readonly anchor: HTMLElement | PopoverArea;
  readonly body: HTMLElement;
  readonly classes: readonly string[];
  readonly placement?: PopoverPlacement;
  readonly initialFocus?: boolean;
  /** Keys that the page hears, and no hotkey of Obsidian. */
  readonly pageKeys?: readonly PageKey[];
  /** `true` keeps the popover open. */
  readonly onCloseRequest?: (reason: PopoverCloseReason) => boolean;
  /** Whether an element outside the popover belongs to it, so that a press on it does not close the popover. */
  readonly holds?: (element: Element) => boolean;
  readonly onHidden?: () => void;
}

const PINNED = "data-pinned-hover-popover";

const OBSIDIAN_FLOATING = `.menu, .suggestion-container, .popover:not([${PINNED}])`;

export class PinnedHoverPopover extends HoverPopover {
  readonly #options: PinnedHoverPopoverOptions;
  readonly #owner: HTMLElement;
  readonly #scope: Scope;

  constructor(options: PinnedHoverPopoverOptions) {
    const { anchor } = options;
    super(options.parent, "rect" in anchor ? null : anchor, 0);
    this.#options = options;
    this.#owner = "rect" in anchor ? anchor.owner : anchor;
    this.#scope = new Scope(options.app.scope);
    this.setIsFocused(true);
    this.hoverEl.addClasses([...options.classes]);
    this.hoverEl.setAttribute(PINNED, "");
    this.hoverEl.tabIndex = -1;
    this.hoverEl.append(options.body);
  }

  protected override homeDocument(): Document {
    return this.#owner.doc;
  }

  override onload(): void {
    const { app, body, placement, pageKeys = [], initialFocus } = this.#options;
    if (Platform.isMobile) {
      const back = new BackStep(app, () => this.#requestClose("back"));
      back.open();
      this.register(() => back.close());
    }
    this.#scope.register([], "Escape", (event) => {
      if (composing(event)) return;
      this.#requestClose("escape");
      return false;
    });
    for (const { modifiers, key } of pageKeys)
      this.#scope.register(modifiers, key, () => true);
    app.keymap.pushScope(this.#scope);
    this.register(() => app.keymap.popScope(this.#scope));
    const resize = observeResize(
      this.#owner,
      [body, ...(placement?.resizeTargets ?? [])],
      () => this.position(),
    );
    this.register(() => resize[Symbol.dispose]());
    const { doc } = this.hoverEl;
    if (placement?.followsScroll)
      this.registerDomEvent(doc, "scroll", () => this.position(), {
        capture: true,
      });
    this.registerDomEvent(doc, "pointerdown", (event) => this.#press(event), {
      capture: true,
    });
    if (initialFocus) this.hoverEl.focus({ preventScroll: true });
  }

  override position(): void {
    if (this.state === PopoverState.Hidden) return;
    const { anchor, placement } = this.#options;
    if ("rect" in anchor) {
      const { left, bottom } = anchor.rect();
      this.staticPos = { x: left, y: bottom };
    }
    super.position();
    if (placement) placement.place(this.hoverEl);
    else if (Platform.isMobile) this.#endAboveKeyboard();
  }

  #endAboveKeyboard(): void {
    const { style } = this.hoverEl;
    const room =
      style.top === ""
        ? style.maxHeight
        : `calc(100vh - ${style.top} - max(var(--zotlit-window-covered-bottom, 0px), var(--size-4-2)))`;
    if (room !== "") style.setProperty("--zt-popover-room", room);
  }

  contains(node: Node | null): boolean {
    return this.hoverEl.contains(node);
  }

  override hide(): void {
    if (this.state === PopoverState.Hidden) return;
    const held = this.#holdsFocus();
    super.hide();
    if (held) this.#owner.focus({ preventScroll: true });
    this.#options.onHidden?.();
  }

  #requestClose(reason: PopoverCloseReason): void {
    if (!this.#options.onCloseRequest?.(reason)) this.hide();
  }

  #press({ target }: PointerEvent): void {
    if (!(target instanceof Element)) return;
    if (this.contains(target) || this.targetEl?.contains(target)) return;
    if (this.#options.holds?.(target)) return;
    if (target.closest(OBSIDIAN_FLOATING)) return;
    const held = this.#holdsFocus();
    this.#requestClose("outside");
    if (!held || this.state !== PopoverState.Hidden) return;
    const { doc, win } = this.#owner;
    // oxlint-disable-next-line zotlit-obsidian/no-timer-yield -- gives focus back once, after the press that hid the popover; not a loop.
    win.setTimeout(() => {
      const active = doc.activeElement;
      if (!active || active === doc.body)
        this.#owner.focus({ preventScroll: true });
    });
  }

  #holdsFocus(): boolean {
    return this.contains(this.hoverEl.doc.activeElement);
  }
}
