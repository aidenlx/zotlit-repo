import type { CaretPlace, Completed } from "./caret.ts";
import { caretPlace, writeValue } from "./caret.ts";
import { toggled } from "./collections.ts";
import type { Cell, CollectionCell, Popup, PopupState } from "./popup.ts";
import { CHART } from "./popup.ts";
import type { YearCursor } from "./year.ts";
import { cursorSpan, moveYear, spanText } from "./year.ts";

/** The completion of a search field: the place of the caret, and what the person did with the popup there. */
export interface Completion extends PopupState {
  readonly text: string;
  readonly place: CaretPlace;
  /** "soon" waits for a pause, so that the list of keys does not flash between two words. */
  readonly shows: "open" | "soon" | "closed";
  /** The cell that the person reached: with a key, or with a press after which the popup stayed. */
  readonly active: string | null;
}

export const NO_COMPLETION: Completion = {
  text: "",
  place: { _tag: "None" },
  shows: "closed",
  active: null,
  openCollections: null,
  cursor: null,
};

const samePlace = (a: CaretPlace, b: CaretPlace): boolean => {
  if (a._tag === "Key")
    return b._tag === "Key" && a.from === b.from && a.at === b.at;
  if (a._tag === "Value")
    return b._tag === "Value" && a.from === b.from && a.key === b.key;
  return b._tag === "None";
};

/** The completion after a change of the text or the caret. `caret` null is a selection, which has no place. */
export function moved(
  before: Completion,
  text: string,
  caret: number | null,
): Completion {
  const place: CaretPlace =
    caret === null ? { _tag: "None" } : caretPlace(text, caret);
  if (!samePlace(before.place, place))
    return {
      ...NO_COMPLETION,
      text,
      place,
      shows: place._tag === "Key" && place.at === "gap" ? "soon" : "open",
    };
  return { ...before, text, place, active: null, cursor: null };
}

/** True while the popup shows. `lineBelow` is a line under an empty field that the popup would cover. */
export const isShown = (
  { shows, text }: Pick<Completion, "shows" | "text">,
  { focused, lineBelow }: { focused: boolean; lineBelow: boolean },
): boolean => focused && shows === "open" && !(lineBelow && text.trim() === "");

export interface KeyPress {
  readonly key: string;
  readonly shiftKey: boolean;
}

/** What a key does: the text that it writes, and the completion that stays after it. */
export interface Step {
  readonly change: Completed | null;
  readonly keep: Partial<Completion>;
}

const only = (keep: Step["keep"]): Step => ({ change: null, keep });

/** The cell that Enter takes: the one that the person reached, else the preselected one. Null when a later answer has no such cell any more. */
export function activeCell(
  { grid, preselected }: Popup,
  { active }: Pick<Completion, "active">,
): string | null {
  const id = active ?? preselected;
  return grid.some((cells) => cells.some((cell) => cell.id === id)) ? id : null;
}

/** Enter or Tab on a cell. */
export const pick = ({ pick: change }: Cell): Step => ({
  change,
  keep: change?.done ? { shows: "closed" } : {},
});

/** A press of a cell: the popup stays when a person can choose more than one. */
export const press = (cell: Cell): Step =>
  cell.toggle ? { change: cell.toggle, keep: { active: cell.id } } : pick(cell);

/** The years that the person chose in the chart: the popup stays, so that the choice can change. */
export function chooseYears(
  { place }: Popup,
  cursor: YearCursor,
  active: string | null,
): Step | null {
  if (place._tag !== "Value") return null;
  return {
    change: writeValue(place, [
      ...place.before,
      spanText(cursorSpan(cursor)),
      ...place.after,
    ]),
    keep: { active, cursor },
  };
}

function chartKey(popup: Popup, event: KeyPress): Step | null {
  const { body } = popup;
  if (body._tag !== "Years" || !body.chart) return null;
  const cursor = moveYear(body.chart.cursor, event, body.chart.axis);
  return cursor && chooseYears(popup, cursor, CHART);
}

export function toggleCollection(
  { body }: Popup,
  { active, openCollections }: Pick<Completion, "active" | "openCollections">,
  { row }: CollectionCell,
): Step {
  if (body._tag !== "Collections") return only({});
  const rows = body.rows.map((cell) => cell.row);
  return only({
    active,
    openCollections: toggled(rows, row.id, openCollections),
  });
}

function treeKey(
  popup: Popup,
  { active, openCollections }: Pick<Completion, "active" | "openCollections">,
  key: string,
): Step | null {
  const { body } = popup;
  if (body._tag !== "Collections" || !body.tree) return null;
  const at = body.rows.findIndex(({ id }) => id === active);
  const cell = body.rows[at];
  if (!cell) return null;
  const { row } = cell;
  const toggle = () =>
    toggleCollection(popup, { active, openCollections }, cell);
  const goTo = (next: Cell | undefined) => only({ active: next?.id ?? active });
  if (cell.pick === null && (key === "Enter" || key === "Tab")) return toggle();
  if (key === "ArrowRight") {
    if (row.expanded === null) return only({});
    return row.expanded ? goTo(body.rows[at + 1]) : toggle();
  }
  if (key !== "ArrowLeft") return null;
  if (row.expanded === true) return toggle();
  return goTo(
    body.rows
      .slice(0, at)
      .findLast((other) => other.row.depth === row.depth - 1),
  );
}

/** The step of a key in the open popup; null when the key belongs to the text or the field. */
export function keyStep(
  popup: Popup,
  completion: Completion,
  event: KeyPress,
): Step | null {
  const { key, shiftKey } = event;
  const { grid } = popup;
  const { openCollections } = completion;
  const active = activeCell(popup, completion);
  const reached = completion.active === null ? null : active;
  const gone = completion.active !== null && active === null;
  const row = grid.findIndex((cells) => cells.some(({ id }) => id === active));
  const column = grid[row]?.findIndex(({ id }) => id === active) ?? -1;
  const cell = grid[row]?.[column];
  if (reached !== null) {
    const special =
      reached === CHART
        ? chartKey(popup, event)
        : treeKey(popup, { active: reached, openCollections }, key);
    if (special) return special;
  }
  if (key === "Escape") return only({ shows: "closed", active: null });
  if (shiftKey) return null;
  switch (key) {
    case "ArrowDown": {
      if (cell === undefined)
        return popup.first === null ? null : only({ active: popup.first });
      const next = grid[row + 1];
      return only({ active: (next?.[column] ?? next?.at(-1) ?? cell).id });
    }
    case "ArrowUp": {
      if (reached === null) return null;
      const next = grid[row - 1];
      return only({ active: (next?.[column] ?? next?.at(-1))?.id ?? null });
    }
    case "ArrowLeft":
    case "ArrowRight": {
      const cells = grid[row] ?? [];
      if (reached === null || cells.length < 2) return null;
      const next = cells[column + (key === "ArrowLeft" ? -1 : 1)];
      return only({ active: next?.id ?? reached });
    }
    case "Enter":
    case "Tab":
      if (gone) return only({ active: null });
      return cell ? pick(cell) : null;
    case " ":
      return reached !== null && cell?.toggle ? press(cell) : null;
    default:
      return null;
  }
}
