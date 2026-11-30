import type {
  QueryFile,
  QueryFileDirection,
  QueryFileSort,
  QueryFileView,
} from "#core/query-view/query-file.ts";

import type { PropertyKind } from "./view-properties.ts";
import { viewProperties } from "./view-properties.ts";
import type { QueryViewCapabilities } from "./view.tsx";

import { headerSort, withColumnWidth } from "#core/query-view/table-columns.ts";

export type ColumnMenuAction =
  | "hide"
  | "group"
  | "move-left"
  | "move-right"
  | "reset-width"
  | "sort-asc"
  | "sort-desc"
  | "clear-sort"
  | "edit-property"
  | "edit-formula";

export interface ColumnMenuEntry {
  readonly action: ColumnMenuAction;
  readonly disabled?: boolean;
  readonly checked?: boolean;
}

export interface ColumnMenuInput {
  readonly path: string;
  readonly kind: PropertyKind;
  readonly at: number;
  readonly count: number;
  readonly rtl: boolean;
  readonly sized: boolean;
  readonly can: Pick<
    QueryViewCapabilities,
    "properties" | "group" | "columnWidth" | "propertyPages"
  >;
  readonly sortable: boolean;
  readonly sort: readonly QueryFileSort[];
  readonly groupBy: QueryFileSort | undefined;
  readonly grouping: string | null;
}

export function columnHeaderGestures(mobile: boolean): {
  click: "menu" | "sort";
  contextMenu: "menu" | null;
} {
  return mobile
    ? { click: "menu", contextMenu: null }
    : { click: "sort", contextMenu: "menu" };
}

const SORT_DIRECTION = {
  "sort-asc": "ASC",
  "sort-desc": "DESC",
  "clear-sort": null,
} as const satisfies Partial<
  Record<ColumnMenuAction, QueryFileDirection | null>
>;

export function columnMenuEdit({
  action,
  file,
  view,
  path,
  grouping,
  rtl,
}: {
  readonly action: ColumnMenuAction;
  readonly file: QueryFile | null;
  readonly view: QueryFileView;
  readonly path: string;
  readonly grouping: string | null;
  readonly rtl: boolean;
}): Partial<QueryFileView> | null {
  switch (action) {
    case "hide":
      return { order: viewProperties(file, view).withShown(path, false) };
    case "group":
      return grouping !== null && view.groupBy?.property !== grouping
        ? {
            groupBy: { property: grouping, direction: "ASC" },
            groupOrder: undefined,
          }
        : null;
    case "move-left":
    case "move-right": {
      const properties = viewProperties(file, view);
      const order = properties.visible.map((entry) => entry.path);
      const from = order.indexOf(path);
      const step = (action === "move-left") !== rtl ? -1 : 1;
      const to = from + step;
      if (from < 0 || to < 0 || to >= order.length) return null;
      const moved = order.toSpliced(from, 1).toSpliced(to, 0, path);
      return { order: properties.orderOf(moved) };
    }
    case "reset-width":
      return view.columnSize?.[path] === undefined
        ? null
        : { columnSize: withColumnWidth(view.columnSize, path, null) };
    case "sort-asc":
    case "sort-desc":
    case "clear-sort":
      return {
        sort: headerSort(view.sort ?? [], path, SORT_DIRECTION[action]),
      };
    case "edit-property":
    case "edit-formula":
      return null;
    default:
      return action satisfies never;
  }
}

export function columnMenuEntries(input: ColumnMenuInput): ColumnMenuEntry[][] {
  const { can, at, count, rtl } = input;
  const atStart = at <= 0;
  const atEnd = at < 0 || at >= count - 1;
  const sorted = input.sort.find((sort) => sort.property === input.path);
  const groups: (ColumnMenuEntry | false)[][] = [
    [
      can.properties && { action: "hide" },
      can.group &&
        input.grouping !== null && {
          action: "group",
          checked: input.groupBy?.property === input.grouping,
        },
    ],
    [
      { action: "move-left", disabled: rtl ? atEnd : atStart },
      { action: "move-right", disabled: rtl ? atStart : atEnd },
      can.columnWidth && { action: "reset-width", disabled: !input.sized },
    ],
    [
      {
        action: "sort-asc",
        disabled: !input.sortable,
        checked: sorted?.direction === "ASC",
      },
      {
        action: "sort-desc",
        disabled: !input.sortable,
        checked: sorted?.direction === "DESC",
      },
      sorted !== undefined && { action: "clear-sort" },
    ],
    [
      can.propertyPages && {
        action: input.kind === "formula" ? "edit-formula" : "edit-property",
      },
    ],
  ];
  return groups
    .map((group) => group.filter((entry) => entry !== false))
    .filter((group) => group.length > 0);
}
