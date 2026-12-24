import type {
  GroupNames,
  QueryFileDataset,
  QueryFileGroupValue,
  QueryFileView,
} from "#core/query-view/query-file.ts";
import type { QueryViewRow } from "#worker/item-query/query-view.ts";

import type { LayoutRow } from "@zotlit/annotations/obsidian/annot-view/layout.tsx";
import { compareStrings } from "@zotlit/item-query";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { datasetSpec, grouping } from "./datasets.ts";

export function groupPaths(
  dataset: QueryFileDataset | undefined,
): readonly string[] {
  return datasetSpec(dataset).group.map(({ path }) => path);
}

export interface LayoutGroup {
  value: QueryFileGroupValue;
  label: string;
  /** The label of the group without its name. */
  defaultLabel: string;
  count: number;
  shown: boolean;
}

export interface LayoutRows {
  rows: LayoutRow[];
  groups: LayoutGroup[];
  count: number;
}

const groupKey = (value: QueryFileGroupValue): string => value ?? "";

const nameOf = (names: GroupNames, key: string): string | undefined =>
  Object.hasOwn(names, key) ? names[key] : undefined;

type LabeledValue = { value: string; label: string };

function compareLabels(a: LabeledValue, b: LabeledValue): number {
  const byLabel = compareStrings(a.label, b.label);
  return byLabel !== 0 ? byLabel : compareStrings(a.value, b.value);
}

export function layoutRows(
  rows: readonly QueryViewRow[],
  {
    from,
    groupBy,
    groupOrder,
    groupNames = {},
  }: Pick<QueryFileView, "from" | "groupBy" | "groupOrder" | "groupNames">,
): LayoutRows {
  const base = (row: QueryViewRow): LayoutRow => ({
    annotationKey: row.indexedKey,
    attachmentKey: row.attachmentIndexedKey ?? row.indexedKey,
  });
  const by = groupBy && grouping(from, groupBy.property);
  if (!groupBy || !by)
    return { rows: rows.map(base), groups: [], count: rows.length };
  const groups = new Map<
    QueryFileGroupValue,
    { label: string; defaultLabel: string; rows: LayoutRow[] }
  >();
  for (const row of rows)
    for (const { value, label: defaultLabel } of by.place(row)) {
      const key = groupKey(value);
      const label = nameOf(groupNames, key) ?? defaultLabel;
      const group = groups.get(value) ?? { label, defaultLabel, rows: [] };
      group.rows.push({ ...base(row), group: { key, label } });
      groups.set(value, group);
    }
  const sign = groupBy.direction === "DESC" ? -1 : 1;
  let order: QueryFileGroupValue[] = [...groups.keys()]
    .filter((value) => value !== null)
    .sort(
      (a, b) =>
        sign *
        compareLabels(
          { value: a, label: groups.get(a)!.label },
          { value: b, label: groups.get(b)!.label },
        ),
    );
  if (groups.has(null)) order.push(null);
  let hidden: QueryFileGroupValue[] = [];
  if (groupOrder) {
    hidden = order.filter((value) => !groupOrder.includes(value));
    order = groupOrder.filter((value) => groups.has(value));
  }
  const shownRows = order.flatMap((value) => groups.get(value)!.rows);
  const summary = (value: QueryFileGroupValue, shown: boolean) => ({
    value,
    label: groups.get(value)!.label,
    defaultLabel: groups.get(value)!.defaultLabel,
    count: groups.get(value)!.rows.length,
    shown,
  });
  return {
    rows: shownRows,
    groups: [
      ...order.map((value) => summary(value, true)),
      ...hidden.map((value) => summary(value, false)),
    ],
    count: new Set(shownRows.map((row) => row.annotationKey)).size,
  };
}

export interface NameableGroup {
  /** The key of the group in `groupNames`. */
  readonly group: string;
  readonly defaultLabel: string;
  /** Empty for a group without a name. */
  readonly name: string;
}

/** Sorts the groups of the results by their default labels, so that a new name does not move its row. */
export function nameableGroups(
  {
    from,
    groupBy,
    groupNames = {},
  }: Pick<QueryFileView, "from" | "groupBy" | "groupNames">,
  groups: readonly LayoutGroup[],
): NameableGroup[] {
  const by = groupBy && grouping(from, groupBy.property);
  if (!by) return [];
  const found = groups.map(({ value, defaultLabel }) => ({
    value: groupKey(value),
    label: defaultLabel,
  }));
  const labels = new Map<string, string>();
  for (const { value, label } of [
    ...found.filter(({ value }) => value !== "").toSorted(compareLabels),
    ...found.filter(({ value }) => value === ""),
    ...(by.standard?.() ?? []),
    ...Object.keys(groupNames).map((value) => ({
      value,
      label: value === "" ? m.query_view_group_none() : value,
    })),
  ])
    if (!labels.has(value)) labels.set(value, label);
  return [...labels].map(([group, defaultLabel]) => ({
    group,
    defaultLabel,
    name: nameOf(groupNames, group) ?? "",
  }));
}
