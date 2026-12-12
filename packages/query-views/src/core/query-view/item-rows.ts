import type { DragEvent, FocusEvent, HTMLAttributes, MouseEvent } from "react";
import { useSyncExternalStore } from "react";

type ItemSelection = { readonly key: string | null };

export interface ItemRowGestures {
  readonly selection: {
    getState(): { readonly key: string | null };
    getInitialState(): { readonly key: string | null };
    setState: {
      (
        partial:
          | ItemSelection
          | Partial<ItemSelection>
          | ((state: ItemSelection) => ItemSelection | Partial<ItemSelection>),
        replace?: false,
      ): void;
      (
        state: ItemSelection | ((state: ItemSelection) => ItemSelection),
        replace: true,
      ): void;
    };
    subscribe(
      listener: (
        state: { readonly key: string | null },
        previous: { readonly key: string | null },
      ) => void,
    ): () => void;
  };
  first(): string | null;
  click(key: string, event: globalThis.MouseEvent): void;
  select(key: string): void;
  open(key: string, event: globalThis.MouseEvent): void;
  readonly pdfMark?: (key: string, event: globalThis.MouseEvent) => void;
  menu(key: string, event: globalThis.MouseEvent): void;
  drag(key: string, event: DragEvent<HTMLElement>): void;
  shown(rows: ShownRows): void;
}

export const NO_ROWS: ShownRows = { keys: [], scrollTo: () => {} };

export interface ShownRows {
  readonly keys: readonly string[];
  scrollTo(key: string): void;
}

export const ITEM_ROW_ATTRIBUTE = "data-query-item-row";

export const ITEM_ROW_REVEALED_ATTRIBUTE = "data-revealed";

const OWNS_ITS_TAP = 'a, button, [role="button"]';
const OWNS_ITS_MENU = "a, button";

function onControl(
  event: { target: EventTarget; currentTarget: Element },
  controls = OWNS_ITS_TAP,
) {
  const target = event.target as Node;
  if (!target.instanceOf(Element)) return false;
  const control = target.closest(controls);
  return control !== null && event.currentTarget.contains(control);
}

const selectionOfRow = (selected: string | null, key: string) => {
  if (selected === null) return "none";
  return selected === key ? "selected" : "other";
};

export function useItemRow(
  gestures: ItemRowGestures | undefined,
  key: string,
): HTMLAttributes<HTMLElement> & { "data-selected"?: "" } {
  const place = useSyncExternalStore(
    (listener) => gestures?.selection.subscribe(listener) ?? (() => {}),
    () => selectionOfRow(gestures?.selection.getState().key ?? null, key),
  );
  if (!gestures) return {};
  const selected = place === "selected";
  const stop = place === "none" ? gestures.first() === key : selected;
  return {
    [ITEM_ROW_ATTRIBUTE]: key,
    "data-selected": selected ? "" : undefined,
    "aria-current": selected ? "true" : undefined,
    tabIndex: stop ? 0 : -1,
    draggable: true,
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (onControl(event)) gestures.select(key);
      else gestures.click(key, event.nativeEvent);
    },
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) gestures.select(key);
    },
    onDoubleClick: (event: MouseEvent<HTMLElement>) => {
      if (onControl(event)) return;
      gestures.open(key, event.nativeEvent);
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      if (onControl(event, OWNS_ITS_MENU)) return;
      event.preventDefault();
      gestures.menu(key, event.nativeEvent);
    },
    onDragStart: (event: DragEvent<HTMLElement>) => gestures.drag(key, event),
  } as HTMLAttributes<HTMLElement>;
}
