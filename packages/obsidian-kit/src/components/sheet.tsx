import type { IconButtonProps } from "#components/obsidian/icon-button.tsx";
import { Scope } from "obsidian";
import type {
  Dispatch,
  Ref,
  ReactNode,
  PointerEvent as ReactPointerEvent,
  SetStateAction,
} from "react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { composing } from "@zotlit/ui/ime.ts";

import type { Detent, DragSamples, SheetDetents } from "./sheet-drag.ts";
import { releaseVelocity, settle } from "./sheet-drag.ts";

import { useObsidianApp } from "#app-context.ts";
import { BackStep } from "#back-step.ts";
import { IconButton } from "#components/obsidian/icon-button.tsx";
import { pointerDrag } from "#pointer-drag.ts";
import { cn, tooltipAttrs } from "#utils.ts";

import "./sheet.css";

export interface SheetBack {
  label: string;
  run: () => void;
}

export interface SheetHeaderProps {
  title: string;
  back?: SheetBack;
  actions?: ReactNode;
}

export interface SheetProps extends Partial<SheetHeaderProps> {
  detents: SheetDetents;
  detent: Detent;
  onDetent: (next: Detent) => void;
  /** Dims the app behind the sheet. A tap on the dimmed part closes the sheet. */
  modal?: boolean;
  label?: string;
  /** Takes Back and Escape before the sheet closes, and returns `true` when it used them. */
  onEscape?: () => boolean;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

const SheetContext = createContext<{
  readonly headerSlot: HTMLElement | null;
  readonly setHeading: Dispatch<SetStateAction<string | null>>;
} | null>(null);

export function useInSheet(): boolean {
  return useContext(SheetContext) !== null;
}

export function SheetHeader({ title, back, actions }: SheetHeaderProps) {
  const sheet = useContext(SheetContext);
  const slot = sheet?.headerSlot;
  const setHeading = sheet?.setHeading;
  useLayoutEffect(() => {
    setHeading?.(title);
    // The header of the next page can mount before this one unmounts.
    return () => setHeading?.((now) => (now === title ? null : now));
  }, [setHeading, title]);
  if (!slot) return null;
  return createPortal(
    <div className="zt:grid zt:grid-cols-[1fr_auto_1fr] zt:items-center zt:px-(--page-side-padding) zt:py-(--size-4-1)">
      <div className="zt:justify-self-start">
        {back && (
          <SheetButton
            icon="arrow-left"
            label={back.label}
            data-sheet-back=""
            onClick={back.run}
          />
        )}
      </div>
      <div
        data-sheet-title=""
        className="zt:min-w-0 zt:truncate zt:text-(length:--font-ui-medium) zt:font-semibold"
      >
        {title}
      </div>
      <div className="zt:flex zt:items-center zt:justify-self-end">
        {actions}
      </div>
    </div>,
    slot,
  );
}

export function SheetButton({
  label,
  className,
  ...rest
}: Omit<IconButtonProps, "size"> & { label: string }) {
  return (
    <IconButton
      size="l"
      {...tooltipAttrs(label)}
      {...rest}
      className={cn("zt:size-(--touch-size-m)", className)}
    />
  );
}

const Held = memo(
  function Held({ children }: { closing: boolean; children: ReactNode }) {
    return <>{children}</>;
  },
  (_, next) => next.closing,
);

const sidebarOpen = (workspace: HTMLElement) =>
  workspace.matches(".is-primary-sidedock-open, .is-secondary-sidedock-open");

/** Stands before the content, so that a scope of the content goes above the scope of the sheet, and a field of the content gets the focus last. */
function SheetHold({
  sheet,
  modal,
  leave,
  close,
}: {
  sheet: { readonly current: HTMLElement | null };
  modal: boolean;
  leave: { readonly current: () => void };
  close: { readonly current: () => void };
}) {
  const app = useObsidianApp();
  useLayoutEffect(() => {
    // PopoverSuggest.open() pushes a scope, so it opens first.
    const back = new BackStep(app, () => leave.current());
    back.open();
    const scope = new Scope(app.scope);
    scope.register([], "Escape", (event) => {
      if (composing(event)) return;
      leave.current();
      return false;
    });
    app.keymap.pushScope(scope);
    sheet.current?.focus({ preventScroll: true });
    return () => {
      app.keymap.popScope(scope);
      back.close();
    };
  }, [app, sheet, leave]);
  useLayoutEffect(() => {
    const { containerEl } = app.workspace;
    let before = sidebarOpen(containerEl);
    // The sheet would lie over a sidebar that opens.
    const sidebars = new MutationObserver(() => {
      const now = sidebarOpen(containerEl);
      if (now && !before) close.current();
      before = now;
    });
    sidebars.observe(containerEl, { attributeFilter: ["class"] });
    return () => sidebars.disconnect();
  }, [app, close]);
  useLayoutEffect(() => {
    const bar = app.mobileNavbar;
    if (modal || !bar) return;
    bar.hide();
    // Obsidian puts its bar back each time that the keyboard closes.
    const returned = new MutationObserver(() => bar.hide());
    returned.observe(app.dom.appContainerEl, { childList: true });
    return () => {
      returned.disconnect();
      bar.show();
    };
  }, [app, modal]);
  return null;
}

export function Sheet({
  detents,
  detent,
  onDetent,
  modal = false,
  label,
  title,
  back,
  actions,
  onEscape,
  ref,
  children,
}: SheetProps) {
  const app = useObsidianApp();
  const sheet = useRef<HTMLDivElement | null>(null);
  // An imperative handle would fill `ref` after `SheetHold` moves the focus.
  const attach = useCallback(
    (node: HTMLDivElement | null) => {
      sheet.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  const [heading, setHeading] = useState<string | null>(null);
  const context = useMemo(() => ({ headerSlot, setHeading }), [headerSlot]);
  const closing = detent === "closed";
  const [present, setPresent] = useState(!closing);
  if (!closing && !present) setPresent(true);

  const leave = useRef(() => {});
  const close = useRef(() => {});
  useLayoutEffect(() => {
    close.current = () => onDetent("closed");
    leave.current = () => {
      if (onEscape?.()) return;
      if (back) back.run();
      else onDetent("closed");
    };
  });

  useLayoutEffect(() => {
    if (!closing || !present) return;
    let gone = false;
    const motions = sheet.current?.getAnimations() ?? [];
    void Promise.allSettled(motions.map(({ finished }) => finished)).then(
      () => {
        if (!gone) setPresent(false);
      },
    );
    return () => {
      gone = true;
    };
  }, [closing, present]);

  const drag = useRef<AbortController>(null);
  useLayoutEffect(() => () => drag.current?.abort(), [closing]);

  const startDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const el = sheet.current;
    if (!el || (event.target as Element).closest('button, [role="button"]'))
      return;
    const heights = { half: el.win.innerHeight / 2, full: el.offsetHeight };
    const heightOf = (at: Detent) => (at === "closed" ? 0 : heights[at]);
    const highest = Math.max(...detents.map(heightOf));
    const controller = new AbortController();
    drag.current = controller;
    const samples: DragSamples = [{ atMs: event.timeStamp, dy: 0 }];
    pointerDrag({
      app,
      press: event.nativeEvent,
      axis: "y",
      handle: event.currentTarget,
      cursor: "is-grabbing",
      controller,
      move: (dy, atMs) => {
        samples.push({ atMs, dy });
        el.dataset.dragging = "";
        el.style.setProperty(
          "--zt-sheet-drag",
          `${Math.max(dy, heightOf(detent) - highest)}px`,
        );
      },
      drop: (dy, atMs) => {
        const velocity = releaseVelocity(samples, { atMs, dy });
        const next = settle({ detents, heights, from: detent, dy, velocity });
        if (next !== detent) onDetent(next);
      },
      end: () => {
        delete el.dataset.dragging;
        el.style.removeProperty("--zt-sheet-drag");
      },
    });
  };

  if (!present) return null;
  const panel = (
    <div
      ref={attach}
      tabIndex={-1}
      role="dialog"
      aria-modal={modal || undefined}
      aria-label={heading ?? label}
      data-detent={detent}
      data-mobile=""
      className={cn(
        "menu mod-sheet zt-root zt-sheet zt:group/root",
        closing && "is-closing",
      )}
    >
      {!closing && (
        <SheetHold sheet={sheet} modal={modal} leave={leave} close={close} />
      )}
      <div
        className="zt:shrink-0 zt:touch-none"
        data-ignore-swipe="true"
        onPointerDown={startDrag}
      >
        <div className="menu-grabber" />
        <div ref={setHeaderSlot} className="zt:empty:h-(--size-4-4)" />
      </div>
      <div className="zt:flex zt:min-h-0 zt:flex-1 zt:flex-col zt:overflow-y-auto zt:pb-[calc(var(--zotlit-sheet-covered-bottom)+var(--zt-sheet-below))]">
        <SheetContext value={context}>
          <Held closing={closing}>
            {title !== undefined && (
              <SheetHeader title={title} back={back} actions={actions} />
            )}
            {children}
          </Held>
        </SheetContext>
      </div>
    </div>
  );
  return createPortal(
    modal ? (
      <>
        <div
          className={cn(
            "suggestion-bg zt-sheet-backdrop",
            closing && "is-closing",
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onDetent("closed")}
        />
        {panel}
      </>
    ) : (
      // Obsidian turns off its native buttons for each menu that is a child of the body.
      <div className="zt:contents">{panel}</div>
    ),
    activeDocument.body,
  );
}
