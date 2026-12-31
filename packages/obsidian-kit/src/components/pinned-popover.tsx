import type { PageKey, PopoverPlacement } from "#pinned-hover-popover.ts";
import { cva } from "class-variance-authority";
import type { HoverParent } from "obsidian";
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
import { besidePlace } from "@zotlit/ui/beside-place.ts";

import { Sheet } from "./sheet.tsx";
import { surface } from "./surface.tsx";

import { useObsidianApp } from "#app-context.ts";
import { useIsPhone } from "#phone-store.ts";
import { PinnedHoverPopover } from "#pinned-hover-popover.ts";
import { cn } from "#utils.ts";

import "./pinned-popover.css";

export type { PageKey } from "#pinned-hover-popover.ts";

export interface PinnedPopoverHandle {
  show(): void;
  hide(): void;
  toggle(): void;
  contains(node: Node): boolean;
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

function fillRightEdgeOf(box: HTMLElement): PopoverPlacement {
  return {
    resizeTargets: [box],
    place: (hoverEl) => {
      const rect = box.getBoundingClientRect();
      const gap = gapOf(box);
      const { style } = hoverEl;
      style.top = `${rect.top + gap}px`;
      style.height = `${Math.max(rect.height - 2 * gap, 0)}px`;
      style.maxWidth = `${Math.max(rect.width - 2 * gap, 0)}px`;
      style.left = `${rect.right - gap - hoverEl.offsetWidth}px`;
    },
  };
}

function besideBox({
  box,
  row,
  within,
}: {
  readonly box: HTMLElement;
  readonly row: HTMLElement;
  readonly within: HTMLElement | null;
}): PopoverPlacement {
  return {
    resizeTargets: [box],
    followsScroll: true,
    place: (hoverEl) => {
      const rect = box.getBoundingClientRect();
      const { style } = hoverEl;
      style.setProperty("--zt-pinned-max-height", `${rect.height}px`);
      const { left, top } = besidePlace({
        box: rect,
        rowTop: row.getBoundingClientRect().top,
        bounds: within?.getBoundingClientRect() ?? {
          left: 0,
          right: box.win.innerWidth,
        },
        gap: gapOf(box),
        width: hoverEl.offsetWidth,
        height: hoverEl.offsetHeight,
      });
      style.left = `${left}px`;
      style.top = `${top}px`;
    },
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

const EnclosingPopover = createContext<PopoverNode | null>(null);

const SHEET_DETENTS = ["closed", "full"] as const;

export function PinnedPopover(props: PinnedPopoverProps) {
  if (!useIsPhone()) return <AnchoredPopover {...props} />;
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
  pageKeys,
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
        classes: ["zt-root", "zt-pinned-popover"],
        placement: beside?.current
          ? besideBox({
              box: beside.current,
              row: anchor.current,
              within: within?.current ?? null,
            })
          : inset?.current
            ? fillRightEdgeOf(inset.current)
            : undefined,
        onCloseRequest: (reason) =>
          reason !== "outside" && (escape.current?.() ?? false),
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
