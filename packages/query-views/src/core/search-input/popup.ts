import type {
  AuthorNote,
  PaperCount,
  SearchValues,
  ValueCount,
} from "#worker/item-query/value-counts.ts";

import { searchFold } from "@zotlit/shared/search-fold";
import type { SearchKey, YearSpan } from "@zotlit/shared/search-string";

import type { Completed, CaretPlace, KeyPlace, ValuePlace } from "./caret.ts";
import { completeKey, completeValue, keysFor, writeValue } from "./caret.ts";
import type { CollectionRow } from "./collections.ts";
import { collectionHits, treeRows, withParents } from "./collections.ts";
import type {
  QuickSpan,
  TypedSpan,
  YearAxis,
  YearCursor,
  YearHint,
} from "./year.ts";
import {
  cursorOf,
  cursorSpan,
  quickSpans,
  spanText,
  startsYear,
  typedYears,
  yearAxis,
} from "./year.ts";

import {
  authorTexts,
  canWrite,
  narrow,
  paperTexts,
} from "#worker/item-query/value-counts.ts";

/** A part of the popup that writes a text. The keys reach only the cells of `grid`. */
export interface Cell {
  /** Names what the cell writes and not its place, so the highlight stays with its value when a later answer changes the rows. */
  readonly id: string;
  /** The text that Enter, Tab or a press writes. Null for a collection that only opens: the search text has no form for its name. */
  readonly pick: Completed | null;
  /** The text that Space or a press writes when a person can choose more than one: the popup stays. */
  readonly toggle?: Completed;
}

export interface KeyRow extends Cell {
  /** Null for the row that starts a condition to leave out. */
  readonly key: SearchKey | null;
  readonly excluded: boolean;
}

type ValueNote =
  | AuthorNote
  | ({ readonly _tag: "Paper" } & Pick<PaperCount, "creators" | "year">);

export interface ValueRow extends Cell {
  readonly label: string;
  readonly papers: number;
  readonly note: ValueNote | null;
}

export interface CollectionCell extends Cell {
  readonly row: CollectionRow;
}

export interface ColorCell extends Cell {
  readonly color: string;
  readonly papers: number;
  readonly chosen: boolean;
}

export const CHART = "chart";

export interface YearChart extends Cell {
  readonly axis: YearAxis;
  /** The span that the text has, with its open end at the end of the axis. */
  readonly chosen: YearSpan | null;
  readonly cursor: YearCursor;
}

export type PopupBody =
  | { readonly _tag: "Keys"; readonly rows: readonly KeyRow[] }
  | { readonly _tag: "Reading" }
  | { readonly _tag: "Failed" }
  /** No paper that the rest of the search leaves has a value that fits. */
  | { readonly _tag: "Nothing" }
  | { readonly _tag: "UnreadPdfs"; readonly why: "no-text" | "reading" }
  | {
      readonly _tag: "Values";
      readonly rows: readonly ValueRow[];
      readonly more: boolean;
    }
  | {
      readonly _tag: "Collections";
      readonly rows: readonly CollectionCell[];
      readonly tree: boolean;
      readonly more: boolean;
    }
  | { readonly _tag: "Colors"; readonly cells: readonly ColorCell[] }
  | {
      readonly _tag: "Years";
      readonly years: Extract<SearchValues, { key: "year" }>["years"];
      readonly chart: YearChart | null;
      readonly quick: readonly (QuickSpan & Cell)[];
      readonly typed: readonly (TypedSpan & Cell)[];
      readonly hint: YearHint | null;
    };

export interface Popup {
  readonly place: KeyPlace | ValuePlace;
  readonly body: PopupBody;
  /** The cells as the arrow keys go through them. */
  readonly grid: readonly (readonly Cell[])[];
  /** The cell that ArrowDown goes to when no cell is active. */
  readonly first: string | null;
  /** The cell that Enter takes before the person moves to another one. */
  readonly preselected: string | null;
}

/** True while the typed text is a value that papers have, or the start of one: an answer with no paper is then of a text before it. The popup shows each color and the chart of the years also when none of them fits. */
export function hasUnfinishedValue({
  place,
  body,
  preselected,
}: Popup): boolean {
  if (place._tag !== "Value") return false;
  switch (body._tag) {
    case "Reading":
    case "Values":
    case "Collections":
      return true;
    case "Colors":
      return (
        place.typed.trim() === "" ||
        preselected !== null ||
        body.cells.some(({ chosen, papers }) => chosen && papers > 0)
      );
    case "Years":
      return (
        body.typed.some(({ papers }) => papers > 0) ||
        startsYear(place.entry, body.years)
      );
    default:
      return false;
  }
}

export interface PopupChoices {
  readonly keyLabels: { readonly [Key in SearchKey]: string };
  readonly typeLabel: (itemType: string) => string;
  readonly colorLabel: (color: string) => string;
  /** The colors that Zotero offers, which show with no paper too. */
  readonly colors: readonly string[];
}

/** What the person did in the popup, which the text does not say. */
export interface PopupState {
  readonly openCollections: ReadonlySet<string> | null;
  readonly cursor: YearCursor | null;
}

const MOST_ROWS = 100;

const popupOfRows = (
  { place, body }: Pick<Popup, "place" | "body">,
  rows: readonly Cell[],
  preselected: boolean,
): Popup => {
  const first = rows[0]?.id ?? null;
  return {
    place,
    body,
    grid: rows.map((row) => [row]),
    first,
    preselected: preselected ? first : null,
  };
};

type Message = Extract<
  PopupBody,
  { _tag: "Reading" | "Failed" | "Nothing" | "UnreadPdfs" }
>;

const bare = (place: Popup["place"], body: Message) =>
  popupOfRows({ place, body }, [], false);

function keyPopup(place: KeyPlace, { keyLabels }: PopupChoices): Popup | null {
  const keys = keysFor(place, keyLabels);
  if (keys.length === 0) return null;
  const { typed, excluded, to } = place;
  const rows: KeyRow[] = keys.map((key) => ({
    id: `key-${key}`,
    key,
    excluded,
    pick: completeKey(place, key),
  }));
  if (typed === "" && !excluded)
    rows.push({
      id: "key-exclude",
      key: null,
      excluded: true,
      pick: { from: to, to, insert: "-", caret: to + 1, done: false },
    });
  return popupOfRows(
    { place, body: { _tag: "Keys", rows } },
    rows,
    place.at === "blank",
  );
}

const unique = (values: readonly string[]) => [...new Set(values)];

interface PlacedText {
  readonly text: string;
  readonly place: ValuePlace;
  /** False until the values answer the typed text: a value that fits can still come. */
  readonly answered: boolean;
}

interface ValueEntry extends ValueCount {
  readonly label?: string;
  readonly note?: ValueNote | null;
}

function valuesPopup<Entry extends ValueEntry>(
  { text, place, answered }: PlacedText,
  {
    entries,
    texts,
    cut,
    empty = { _tag: answered ? "Nothing" : "Reading" },
  }: {
    readonly entries: readonly Entry[];
    readonly texts?: (entry: Entry) => readonly string[];
    readonly cut: boolean;
    /** What the popup says when no entry fits. */
    readonly empty?: Message | undefined;
  },
): Popup {
  const fitting = narrow(entries, place.typed, texts);
  const rows = fitting
    .slice(0, MOST_ROWS)
    .map(({ value, label = value, papers, note = null }): ValueRow => ({
      id: `value-${value}`,
      label,
      papers,
      note,
      pick: completeValue(
        text,
        place,
        unique([...place.before, value, ...place.after]),
      ),
    }));
  if (rows.length === 0) return bare(place, empty);
  const more = cut || fitting.length > rows.length;
  return popupOfRows(
    { place, body: { _tag: "Values", rows, more } },
    rows,
    true,
  );
}

function papersPopup(
  question: PlacedText,
  { values, cut, state }: Extract<SearchValues, { state: unknown }>,
): Popup {
  const why =
    state._tag === "Unavailable" && state.reason === "pdf-text"
      ? "no-text"
      : state._tag === "Ready" && state.updating
        ? "reading"
        : null;
  return valuesPopup(question, {
    entries: values.map((paper) => ({
      ...paper,
      label: paper.title || paper.value,
      note: {
        _tag: "Paper" as const,
        creators: paper.creators,
        year: paper.year,
      },
    })),
    texts: paperTexts,
    cut,
    empty: why === null ? undefined : { _tag: "UnreadPdfs", why },
  });
}

function collectionPopup(
  { text, place }: PlacedText,
  collections: Extract<SearchValues, { key: "collection" }>["collections"],
  open: PopupState["openCollections"],
): Popup {
  const offered = collections.filter(({ papers }) => papers > 0);
  const written = offered.filter(({ value }) => canWrite(value));
  const tree = place.typed.trim() === "";
  const found = tree
    ? treeRows(withParents(written, offered), open)
    : collectionHits(written, place.typed);
  const rows = (tree ? found : found.slice(0, MOST_ROWS)).map(
    (row): CollectionCell => ({
      id: `collection-${row.id}`,
      row,
      pick: canWrite(row.collection.value)
        ? completeValue(text, place, [row.collection.value])
        : null,
    }),
  );
  if (rows.length === 0) return bare(place, { _tag: "Nothing" });
  const more = found.length > rows.length;
  return popupOfRows(
    { place, body: { _tag: "Collections", rows, tree, more } },
    rows,
    !tree,
  );
}

const COLOR_COLUMNS = 4;

function colorPopup(
  { text, place }: PlacedText,
  counts: readonly ValueCount[],
  { colors, colorLabel }: PopupChoices,
): Popup {
  const papers = new Map(counts.map((each) => [each.value, each.papers]));
  const offered = unique([...colors, ...papers.keys()]);
  const written = [...place.before, place.entry, ...place.after];
  const chosen = unique(
    written.map((value) => searchFold(value.trim())),
  ).filter((value) => offered.includes(value));
  const cells = offered.map((color): ColorCell => {
    const isChosen = chosen.includes(color);
    const added = isChosen ? chosen : [...chosen, color];
    const toggled = isChosen ? chosen.filter((each) => each !== color) : added;
    return {
      id: `color-${color}`,
      color,
      papers: papers.get(color) ?? 0,
      chosen: isChosen,
      pick: completeValue(text, place, added),
      toggle: writeValue(place, toggled),
    };
  });
  const reachable = cells.filter((cell) => cell.papers > 0 || cell.chosen);
  if (reachable.length === 0) return bare(place, { _tag: "Nothing" });
  const typed = searchFold(place.typed.trim());
  const fits = reachable.find(
    ({ color, chosen: isChosen }) =>
      typed !== "" &&
      !isChosen &&
      (color.startsWith(typed) ||
        searchFold(colorLabel(color)).startsWith(typed)),
  );
  return {
    place,
    body: { _tag: "Colors", cells },
    grid: Array.from(
      { length: Math.ceil(cells.length / COLOR_COLUMNS) },
      (_, row) =>
        cells
          .slice(row * COLOR_COLUMNS, (row + 1) * COLOR_COLUMNS)
          .filter((cell) => reachable.includes(cell)),
    ).filter((row) => row.length > 0),
    first: reachable[0]?.id ?? null,
    preselected: fits?.id ?? null,
  };
}

function yearPopup(
  { text, place }: PlacedText,
  { years, thisYear }: Extract<SearchValues, { key: "year" }>,
  cursor: YearCursor | null,
): Popup {
  if (years.length === 0) return bare(place, { _tag: "Nothing" });
  const { entry, before, after } = place;
  const values = (span: YearSpan) => [...before, spanText(span), ...after];
  const axis = yearAxis(years);
  const { rows, hint, completes } = typedYears(entry, years);
  const [main] = rows;
  const digits = main?.form === "decade" || main?.form === "century";
  const written = main === undefined || digits ? null : main.span;
  const at = axis && (cursor ?? cursorOf(written, axis));
  const chart: YearChart | null = axis &&
    at && {
      id: CHART,
      axis,
      chosen: written && {
        from: written.from ?? axis.from,
        to: written.to ?? axis.to,
      },
      cursor: at,
      pick: completeValue(text, place, values(written ?? cursorSpan(at))),
    };
  const said =
    rows.length === 1 && !completes && hint === null && chart !== null;
  const typed =
    entry === "" || said
      ? []
      : rows.map((row) => ({
          ...row,
          id: `span-${row.form}`,
          pick:
            row.form === "open"
              ? writeValue(place, values(row.span))
              : completeValue(text, place, values(row.span)),
        }));
  const quick =
    entry === "" || said
      ? quickSpans(years, thisYear).map((each) => ({
          ...each,
          id: `quick-${each.form}-${each.number}`,
          pick: completeValue(text, place, values(each.span)),
        }))
      : [];
  const first = typed[0]?.id ?? chart?.id ?? quick[0]?.id ?? null;
  return {
    place,
    body: {
      _tag: "Years",
      years,
      chart,
      quick,
      typed,
      hint: entry === "" || said ? null : hint,
    },
    grid: [
      ...(chart ? [[chart]] : []),
      ...(quick.length > 0 ? [quick] : []),
      ...typed.map((row) => [row]),
    ],
    first,
    preselected: completes ? first : null,
  };
}

/** The popup of a place, or null when it has nothing to offer. `values` null is an answer that is not there yet. */
export function popupOf(
  {
    text,
    place,
    values,
    answered,
  }: Pick<PlacedText, "text" | "answered"> & {
    readonly place: CaretPlace;
    readonly values: SearchValues | "failed" | null;
  },
  choices: PopupChoices,
  { openCollections, cursor }: PopupState,
): Popup | null {
  if (place._tag === "None") return null;
  if (place._tag === "Key") return keyPopup(place, choices);
  if (values === "failed") return bare(place, { _tag: "Failed" });
  if (values?.key !== place.key) return bare(place, { _tag: "Reading" });
  const question = { text, place, answered };
  switch (values.key) {
    case "tag":
      return valuesPopup(question, {
        entries: values.values,
        cut: values.cut,
      });
    case "author": {
      const entries =
        place.typed.trim() === ""
          ? values.values.filter(({ mostlyOthers }) => !mostlyOthers)
          : values.values;
      return valuesPopup(question, {
        entries,
        texts: authorTexts,
        cut: values.cut || entries.length < values.values.length,
      });
    }
    case "type":
      return valuesPopup(question, {
        entries: values.values.map(({ value, papers }) => ({
          value: choices.typeLabel(value),
          papers,
        })),
        cut: false,
      });
    case "collection":
      return collectionPopup(question, values.collections, openCollections);
    case "color":
      return colorPopup(question, values.values, choices);
    case "year":
      return yearPopup(question, values, cursor);
    case "cites":
    case "citedby":
      return papersPopup(question, values);
  }
}
