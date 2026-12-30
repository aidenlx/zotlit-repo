import type { IconButtonProps } from "#components/obsidian/icon-button.tsx";
import { Scope } from "obsidian";
import type { Ref, ReactNode, PointerEvent as ReactPointerEvent } from "react";
import {
  createContext,
  memo,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { composing } from "@zotlit/ui/ime.ts";

import { BackStep } from "./back-step.ts";
import type { Detent, DragSample, SheetDetents } from "./sheet-drag.ts";
import { releaseVelocity, settle } from "./sheet-drag.ts";

import { useObsidianApp } from "#app-context.ts";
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
  /** Takes Back and Escape before the sheet closes, and returns `true` when it used them. */
  onEscape?: () => boolean;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}

/** `undefined` outside a sheet, and `null` until the header of the sheet is in the page. */
const HeaderSlot = createContext<HTMLElement | null | undefined>(undefined);

export function useInSheet(): boolean {
  return useContext(HeaderSlot) !== undefined;
}

/** The header row of the sheet around it. */
export function SheetHeader({ title, back, actions }: SheetHeaderProps) {
  const slot = useContext(HeaderSlot);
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

/** A button of the header row, at the size of a finger. */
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

/** Takes the keys and Back as it mounts. It stands before the content, so that a scope of the content goes above the scope of the sheet, and a field of the content gets the focus last. */
function SheetHold({
  sheet,
  leave,
}: {
  sheet: { readonly current: HTMLElement | null };
  leave: { readonly current: () => void };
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
  return null;
}

export function Sheet({
  detents,
  detent,
  onDetent,
  modal = false,
  title,
  back,
  actions,
  onEscape,
  ref,
  children,
}: SheetProps) {
  const app = useObsidianApp();
  const sheet = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => sheet.current!);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const closing = detent === "closed";
  const [present, setPresent] = useState(!closing);
  if (!closing && !present) setPresent(true);

  const leave = useRef(() => {});
  useLayoutEffect(() => {
    leave.current = () => {
      if (onEscape?.()) return;
      if (back) back.run();
      else onDetent("closed");
    };
  });

  useLayoutEffect(() => {
    if (!closing || !present) return;
    let gone = false;
    const motions = sheet.current?.getAnimations?.() ?? [];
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
    const samples: DragSample[] = [{ at: performance.now(), dy: 0 }];
    pointerDrag({
      app,
      press: event.nativeEvent,
      axis: "y",
      handle: event.currentTarget,
      cursor: "is-grabbing",
      controller,
      move: (dy) => {
        samples.push({ at: performance.now(), dy });
        el.dataset.dragging = "";
        el.style.setProperty(
          "--zt-sheet-drag",
          `${Math.max(dy, heightOf(detent) - highest)}px`,
        );
      },
      drop: (dy) => {
        const velocity = releaseVelocity(samples, {
          at: performance.now(),
          dy,
        });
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
  return createPortal(
    <>
      {modal && (
        <div
          className={cn(
            "suggestion-bg zt-sheet-backdrop",
            closing && "is-closing",
          )}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onDetent("closed")}
        />
      )}
      <div
        ref={sheet}
        tabIndex={-1}
        role={title === undefined ? undefined : "dialog"}
        aria-modal={modal || undefined}
        aria-label={title}
        data-detent={detent}
        data-mobile=""
        className={cn(
          "menu mod-sheet zt-root zt-sheet zt:group/root",
          closing && "is-closing",
        )}
      >
        {!closing && <SheetHold sheet={sheet} leave={leave} />}
        <div
          className="zt:shrink-0 zt:touch-none"
          data-ignore-swipe="true"
          onPointerDown={startDrag}
        >
          <div className="menu-grabber" />
          <div ref={setSlot} className="zt:empty:h-(--size-4-4)" />
        </div>
        <div className="zt:flex zt:min-h-0 zt:flex-1 zt:flex-col zt:overflow-y-auto zt:pb-[calc(var(--zotlit-window-covered-bottom)+var(--zt-sheet-below))]">
          <HeaderSlot value={slot}>
            <Held closing={closing}>
              {title !== undefined && (
                <SheetHeader title={title} back={back} actions={actions} />
              )}
              {children}
            </Held>
          </HeaderSlot>
        </div>
      </div>
    </>,
    activeDocument.body,
  );
}
