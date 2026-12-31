import type { PopupAnchor } from "./mark-popup.tsx";
import type { ReaderSurfaceState } from "./reader-surface-state.ts";
import {
  drawsNoPopup,
  hasWords,
  selectFloatingHead,
} from "./reader-surface-state.ts";

export type PopupVariantKind = "selected" | "create";

/** What of the state wants a popup now. */
export function popupVariantOf({
  floating,
}: ReaderSurfaceState): PopupVariantKind | null {
  if (drawsNoPopup(floating)) return null;
  if (floating.kind === "create")
    return floating.step === "adjusting" ? null : "create";
  const adjusts =
    floating.adjust !== undefined && floating.adjust.phase !== "saving";
  return floating.quiet || adjusts ? null : "selected";
}

/** Another tab covers the PDF: a change waits, and the popup draws it once the PDF is back. */
export function planCover(
  waits: boolean,
  { covered, refresh }: { covered: boolean; refresh: boolean },
): { readonly refresh: boolean; readonly waits: boolean } {
  const due = waits || refresh;
  return covered
    ? { refresh: false, waits: due }
    : { refresh: due, waits: false };
}

export type PopupPlan =
  | { readonly kind: "none" }
  | { readonly kind: "open"; readonly anchor: PopupAnchor }
  /** Without an anchor the open popup docks at the lower edge. */
  | {
      readonly kind: "keep";
      readonly refresh: boolean;
      readonly anchor: PopupAnchor | null;
    }
  | { readonly kind: "hide" };

export function planPopup(
  state: ReaderSurfaceState,
  {
    anchor,
    isOpen,
    keyboardOpen,
    refresh,
  }: {
    anchor: PopupAnchor | null;
    isOpen: boolean;
    keyboardOpen: boolean;
    refresh: boolean;
  },
): PopupPlan {
  if (anchor)
    return isOpen
      ? { kind: "keep", refresh, anchor }
      : { kind: "open", anchor };
  if (!isOpen) return { kind: "none" };
  const { floating } = state;
  const adjusting = floating.kind === "create" && floating.step === "adjusting";
  return keyboardOpen && !adjusting && holdsField(state)
    ? { kind: "keep", refresh, anchor: null }
    : { kind: "hide" };
}

/** The identity of the content: another one starts with empty fields. */
export function popupContentKey(state: ReaderSurfaceState): string {
  const { kind, markId } = selectFloatingHead(state);
  const { floating } = state;
  return `${kind}:${floating.kind === "create" ? floating.key : markId}`;
}

function openField(state: ReaderSurfaceState): string | null {
  const { kind, markId, commenting, tagging } = selectFloatingHead(state);
  if (!commenting && !tagging) return null;
  return `${tagging ? "tags" : "comment"} of ${kind} ${markId}`;
}

/**
 * Whether the pages scroll to the text of the open field: one time for each
 * field, once the pages end above the keyboard.
 */
export function planFieldScroll(
  state: ReaderSurfaceState,
  {
    isOpen,
    keyboard,
    pagesBottom,
    scrolledFor,
    viewHeight,
  }: {
    isOpen: boolean;
    keyboard: number;
    pagesBottom: () => number | null;
    scrolledFor: string | null;
    viewHeight: number;
  },
): { readonly scrolls: boolean; readonly scrolledFor: string | null } {
  const field = isOpen && keyboard > 0 ? openField(state) : null;
  if (field === null || field === scrolledFor)
    return { scrolls: false, scrolledFor: field };
  const bottom = pagesBottom();
  const keyboardMoves = bottom === null || bottom > viewHeight - keyboard + 1;
  return keyboardMoves
    ? { scrolls: false, scrolledFor }
    : { scrolls: true, scrolledFor: field };
}

function holdsField(state: ReaderSurfaceState): boolean {
  const { floating } = state;
  const { commenting, tagging } = selectFloatingHead(state);
  return (
    commenting || tagging || (floating.kind === "create" && hasWords(floating))
  );
}
