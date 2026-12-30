import { cva } from "class-variance-authority";
import type { App, HoverParent, Modifier } from "obsidian";
import { PopoverState, Scope } from "obsidian";
import type { HTMLAttributes, Ref, RefObject } from "react";
import {
  Fragment,
  createContext,
  useContext,
  useLayoutEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { composing } from "@zotlit/ui/ime.ts";

import { BackStep } from "./back-step.ts";
import { Sheet } from "./sheet.tsx";
import { surface } from "./surface.tsx";

import { useObsidianApp } from "#app-context.ts";
import { HoverPopover } from "#hover-popover.ts";
import { observeResize } from "#observe-resize.ts";
import { Platform } from "#platform.ts";
import { cn } from "#utils.ts";

import "./pinned-popover.css";

export interface PinnedPopoverHandle {
  show(): void;
  hide(): void;
  toggle(): void;
  contains(node: Node): boolean;
}

export interface PageKey {
  readonly modifiers: Modifier[];
  readonly key: string;
}

export interface PinnedPopoverProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "popover"
> {
  anchor: RefObject<HTMLElement | null>;
  handle?: Ref<PinnedPopoverHandle>;
  inset?: RefObject<HTMLElement | null>;
  beside?: RefObject<HTMLElement | null>;
  within?: RefObject<HTMLElement | null>;
  onEscape?: () => boolean;
  initialFocus?: boolean;
  pageKeys?: readonly PageKey[];
  onOpenChange?: (open: boolean) => void;
  variant?: "menu" | "chooser-menu";
  ref?: Ref<HTMLDivElement>;
}

const MENU_SURFACE = surface({ variant: "menu", blur: true });

const popover = cva("", {
  variants: {
    variant: {
      menu: MENU_SURFACE,
      "chooser-menu": `${themeHook.chooser} ${MENU_SURFACE}`,
    },
  },
});

export const PINNED_POPOVER_BODY = "zt-pinned-popover-body";

const OBSIDIAN_FLOATING =
  ".menu, .suggestion-container, .popover:not(.zt-pinned-popover)";

interface PinnedHoverPopoverOptions {
  app: App;
  parent: HoverParent;
  anchor: HTMLElement;
  body: HTMLElement;
  inset: HTMLElement | null;
  beside: HTMLElement | null;
  within: HTMLElement | null;
  onEscape: () => boolean;
  initialFocus: boolean;
  pageKeys: readonly PageKey[];
  holds: (element: Element) => boolean;
  onHidden: () => void;
}

class PinnedHoverPopover extends HoverPopover {
  readonly #options: PinnedHoverPopoverOptions;
  readonly #scope: Scope;

  constructor(options: PinnedHoverPopoverOptions) {
    super(options.parent, options.anchor, 0);
    this.#options = options;
    this.#scope = new Scope(options.app.scope);
    this.setIsFocused(true);
    this.hoverEl.addClasses(["zt-root", "zt-pinned-popover"]);
    this.hoverEl.tabIndex = -1;
    this.hoverEl.append(options.body);
  }

  override onload(): void {
    const { app, anchor, holds, body } = this.#options;
    const leave = () => {
      if (!this.#options.onEscape()) this.hide();
    };
    if (Platform.isMobile) {
      const back = new BackStep(app, leave);
      // PopoverSuggest.open() pushes a scope. Open it before the scope of the popover, so that the popover gets the keys first.
      back.open();
      this.register(() => back.close());
    }
    this.#scope.register([], "Escape", (event) => {
      if (composing(event)) return;
      leave();
      return false;
    });
    for (const { modifiers, key } of this.#options.pageKeys)
      this.#scope.register(modifiers, key, () => true);
    app.keymap.pushScope(this.#scope);
    this.register(() => app.keymap.popScope(this.#scope));
    const { inset, beside } = this.#options;
    const resize = observeResize(
      anchor,
      [body, inset, beside].filter((box) => box !== null),
      () => this.position(),
    );
    if (beside) {
      this.registerDomEvent(this.hoverEl.doc, "scroll", () => this.position(), {
        capture: true,
      });
    }
    this.register(() => resize[Symbol.dispose]());
    this.registerDomEvent(
      this.hoverEl.doc,
      "pointerdown",
      ({ target }) => {
        if (!(target instanceof Element)) return;
        if (anchor.contains(target) || holds(target)) return;
        if (target.closest(OBSIDIAN_FLOATING)) return;
        const held = this.hoverEl.contains(this.hoverEl.doc.activeElement);
        this.hide();
        if (!held) return;
        const { doc, win } = this.hoverEl;
        // oxlint-disable-next-line zotlit-obsidian/no-timer-yield -- gives focus back once, after the press that hid the popover; not a loop.
        win.setTimeout(() => {
          const active = doc.activeElement;
          if (!active || active === doc.body)
            anchor.focus({ preventScroll: true });
        });
      },
      { capture: true },
    );
    if (this.#options.initialFocus) this.hoverEl.focus({ preventScroll: true });
  }

  override position(): void {
    super.position();
    if (this.#options.beside) {
      this.#placeBeside(this.#options.beside);
      return;
    }
    const box = this.#options.inset;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const gap = gapOf(box);
    const { style } = this.hoverEl;
    style.top = `${rect.top + gap}px`;
    style.height = `${Math.max(rect.height - 2 * gap, 0)}px`;
    style.maxWidth = `${Math.max(rect.width - 2 * gap, 0)}px`;
    style.left = `${rect.right - gap - this.hoverEl.offsetWidth}px`;
  }

  #placeBeside(box: HTMLElement): void {
    const rect = box.getBoundingClientRect();
    const row = this.#options.anchor.getBoundingClientRect();
    const bounds = this.#options.within?.getBoundingClientRect() ?? {
      left: 0,
      right: box.win.innerWidth,
    };
    const { style } = this.hoverEl;
    style.setProperty("--zt-pinned-max-height", `${rect.height}px`);
    const { left, top } = besidePlace({
      box: rect,
      rowTop: row.top,
      bounds,
      gap: gapOf(box),
      width: this.hoverEl.offsetWidth,
      height: this.hoverEl.offsetHeight,
    });
    style.left = `${left}px`;
    style.top = `${top}px`;
  }

  contains(node: Node): boolean {
    return this.hoverEl.contains(node);
  }

  override hide(): void {
    if (this.state === PopoverState.Hidden) return;
    const { anchor, onHidden } = this.#options;
    const held = this.hoverEl.contains(this.hoverEl.doc.activeElement);
    super.hide();
    if (held) anchor.focus({ preventScroll: true });
    onHidden();
  }
}

export function besidePlace({
  box,
  rowTop,
  bounds,
  gap,
  width,
  height,
}: {
  readonly box: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "height">;
  readonly rowTop: number;
  readonly bounds: { readonly left: number; readonly right: number };
  readonly gap: number;
  readonly width: number;
  readonly height: number;
}): { readonly left: number; readonly top: number } {
  const shown = Math.min(height, box.height);
  const leftRoom = box.left - bounds.left;
  const rightRoom = bounds.right - box.right;
  const left = leftRoom >= rightRoom ? box.left - gap - width : box.right + gap;
  return {
    left: Math.max(bounds.left, Math.min(left, bounds.right - width)),
    top: Math.max(box.top, Math.min(rowTop, box.bottom - shown)),
  };
}

function gapOf(box: HTMLElement): number {
  return Number.parseFloat(
    box.win.getComputedStyle(box).getPropertyValue("--size-4-2"),
  );
}

interface LivePopover {
  contains(node: Node): boolean;
  hide(): void;
}

class PopoverNode {
  readonly children = new Set<PopoverNode>();
  live: LivePopover | null = null;

  contains(node: Node): boolean {
    return (
      this.live?.contains(node) === true ||
      [...this.children].some((child) => child.contains(node))
    );
  }
}

const NO_PAGE_KEYS: readonly PageKey[] = [];

const EnclosingPopover = createContext<PopoverNode | null>(null);

const SHEET_DETENTS = ["closed", "full"] as const;

export function PinnedPopover(props: PinnedPopoverProps) {
  if (!Platform.isPhone) return <AnchoredPopover {...props} />;
  const {
    inset: _inset,
    beside: _beside,
    within: _within,
    initialFocus: _initialFocus,
    pageKeys: _pageKeys,
    ...sheet
  } = props;
  return <SheetPopover {...sheet} />;
}

function usePopoverNode(): PopoverNode {
  const enclosing = useContext(EnclosingPopover);
  const [node] = useState(() => new PopoverNode());
  useLayoutEffect(() => {
    enclosing?.children.add(node);
    return () => {
      enclosing?.children.delete(node);
      node.live?.hide();
    };
  }, [enclosing, node]);
  return node;
}

function SheetPopover({
  anchor,
  handle,
  onEscape,
  onOpenChange,
  variant,
  ref,
  children,
  className,
  ...rest
}: Omit<
  PinnedPopoverProps,
  "inset" | "beside" | "within" | "initialFocus" | "pageKeys"
>) {
  const node = usePopoverNode();
  const sheet = useRef<HTMLDivElement>(null);
  const [{ open, round, label }, setShown] = useState<{
    open: boolean;
    round: number;
    label?: string;
  }>({ open: false, round: 0 });
  const notify = useRef(onOpenChange);
  useLayoutEffect(() => {
    notify.current = onOpenChange;
  });

  useImperativeHandle(handle, () => {
    const hide = () => {
      if (!node.live) return;
      node.live = null;
      const el = sheet.current;
      if (el?.contains(el.doc.activeElement))
        anchor.current?.focus({ preventScroll: true });
      setShown((last) => ({ ...last, open: false }));
      notify.current?.(false);
    };
    const show = () => {
      if (node.live || !anchor.current) return;
      node.live = {
        contains: (target) => sheet.current?.contains(target) === true,
        hide,
      };
      const label = anchor.current.getAttribute("aria-label") ?? undefined;
      setShown((last) => ({ open: true, round: last.round + 1, label }));
      notify.current?.(true);
    };
    return {
      show,
      hide,
      toggle: () => (node.live ? hide() : show()),
      contains: (target) => node.contains(target),
    };
  }, [anchor, node]);

  return (
    <EnclosingPopover.Provider value={node}>
      <Sheet
        key={round}
        ref={sheet}
        detents={SHEET_DETENTS}
        detent={open ? "full" : "closed"}
        onDetent={(next) => {
          if (next === "closed") node.live?.hide();
        }}
        modal
        label={label}
        onEscape={onEscape}
      >
        <div
          ref={ref}
          {...rest}
          className={cn(popover({ variant }), className, "zt-sheet-popover")}
        >
          {children}
        </div>
      </Sheet>
    </EnclosingPopover.Provider>
  );
}

function AnchoredPopover({
  anchor,
  handle,
  inset,
  beside,
  within,
  onEscape,
  initialFocus = true,
  pageKeys = NO_PAGE_KEYS,
  onOpenChange,
  variant,
  ref,
  children,
  className,
  ...rest
}: PinnedPopoverProps) {
  const app = useObsidianApp();
  const node = usePopoverNode();
  const [parent] = useState<HoverParent>(() => ({ hoverPopover: null }));
  const [body] = useState(() => {
    const box = document.createElement("div");
    box.className = inset
      ? cn(PINNED_POPOVER_BODY, "zt:h-full")
      : PINNED_POPOVER_BODY;
    return box;
  });
  const [mounted, setMounted] = useState<{
    doc: Document;
    round: number;
  } | null>(null);
  const notify = useRef(onOpenChange);
  const escape = useRef(onEscape);
  useLayoutEffect(() => {
    notify.current = onOpenChange;
    escape.current = onEscape;
  });

  useImperativeHandle(handle, () => {
    const show = () => {
      if (node.live || !anchor.current) return;
      const { doc } = anchor.current;
      setMounted((last) =>
        last?.doc === doc ? last : { doc, round: (last?.round ?? 0) + 1 },
      );
      const live = new PinnedHoverPopover({
        app,
        parent,
        anchor: anchor.current,
        body,
        inset: inset?.current ?? null,
        beside: beside?.current ?? null,
        within: within?.current ?? null,
        onEscape: () => escape.current?.() ?? false,
        initialFocus,
        pageKeys,
        holds: (element) => node.contains(element),
        onHidden: () => {
          node.live = null;
          notify.current?.(false);
        },
      });
      node.live = live;
      notify.current?.(true);
      live.showNow();
    };
    const hide = () => node.live?.hide();
    return {
      show,
      hide,
      toggle: () => (node.live ? hide() : show()),
      contains: (target) => node.contains(target),
    };
  }, [
    anchor,
    app,
    beside,
    body,
    initialFocus,
    inset,
    node,
    pageKeys,
    parent,
    within,
  ]);

  return createPortal(
    <EnclosingPopover.Provider value={node}>
      <div
        ref={ref}
        {...rest}
        className={cn(popover({ variant }), className) || undefined}
      >
        {mounted && <Fragment key={mounted.round}>{children}</Fragment>}
      </div>
    </EnclosingPopover.Provider>,
    body,
  );
}
