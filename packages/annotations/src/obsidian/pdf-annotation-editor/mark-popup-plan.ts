import type { ReactElement, ReactNode } from "react";
import { createElement, Fragment } from "react";

import type { PopupAnchor } from "./mark-popup.tsx";
import type { ReaderSurfaceState } from "./reader-surface-state.ts";
import {
  drawsNoPopup,
  hasWords,
  selectFloatingHead,
} from "./reader-surface-state.ts";

export type PopupVariantKind = "selected" | "create";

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

export function holdRefreshWhileCovered(): (view: {
  covered: boolean;
  refresh: boolean;
}) => boolean {
  let held = false;
  return ({ covered, refresh }) => {
    const due = held || refresh;
    held = covered && due;
    return due && !covered;
  };
}

export type PopupPlan =
  | { readonly kind: "none" }
  | { readonly kind: "open"; readonly anchor: PopupAnchor }
  | {
      readonly kind: "keep";
      readonly refresh: boolean;
      readonly anchor: PopupAnchor | "lower-edge";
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
    ? { kind: "keep", refresh, anchor: "lower-edge" }
    : { kind: "hide" };
}

export function keyContentByMark(
  state: ReaderSurfaceState,
  view: ReactNode,
): ReactElement {
  const { kind, markId } = selectFloatingHead(state);
  const { floating } = state;
  const of = floating.kind === "create" ? floating.key : markId;
  return createElement(Fragment, { key: `${kind}:${of}` }, view);
}

function openField(state: ReaderSurfaceState): string | null {
  const { kind, markId, commenting, tagging } = selectFloatingHead(state);
  if (!commenting && !tagging) return null;
  return `${tagging ? "tags" : "comment"} of ${kind} ${markId}`;
}

export function scrollOncePerField(): (
  state: ReaderSurfaceState,
  view: {
    isOpen: boolean;
    keyboard: number;
    pagesBottom: () => number | null;
    viewHeight: number;
  },
) => boolean {
  let scrolledFor: string | null = null;
  return (state, { isOpen, keyboard, pagesBottom, viewHeight }) => {
    const field = isOpen && keyboard > 0 ? openField(state) : null;
    if (field === null) scrolledFor = null;
    if (field === scrolledFor) return false;
    const bottom = pagesBottom();
    const keyboardMoves = bottom === null || bottom > viewHeight - keyboard + 1;
    if (keyboardMoves) return false;
    scrolledFor = field;
    return true;
  };
}

function holdsField(state: ReaderSurfaceState): boolean {
  const { floating } = state;
  const { commenting, tagging } = selectFloatingHead(state);
  return (
    commenting || tagging || (floating.kind === "create" && hasWords(floating))
  );
}
