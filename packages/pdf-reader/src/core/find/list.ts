import type { SearchRow } from "#/core/extensions/contribution.ts";

import type { HitGroup } from "./chapters.ts";

const PAGING = 50;
const FOLD_AFTER_ROWS = 200;

export interface OfferedGroup {
  readonly id: string;
  readonly name: string;
  readonly rows: readonly SearchRow[];
  readonly isLate: boolean;
}

type Shown = readonly [from: number, to: number];

export interface ListChoices {
  readonly open: ReadonlyMap<string, boolean>;
  readonly shown: ReadonlyMap<string, Shown>;
}

export const NO_CHOICES: ListChoices = { open: new Map(), shown: new Map() };

export type ListRow =
  | {
      readonly kind: "group";
      readonly id: string;
      readonly group: HitGroup | OfferedGroup;
      readonly count: number;
      readonly isOpen: boolean;
    }
  | { readonly kind: "hit"; readonly id: string; readonly index: number }
  | {
      readonly kind: "offered";
      readonly id: string;
      readonly row: SearchRow;
    }
  | {
      readonly kind: "earlier" | "more";
      readonly id: string;
      readonly groupId: string;
      readonly count: number;
      readonly shown: Shown;
    };

function shownOf(
  { id, first, count }: HitGroup,
  at: number | null,
  { shown }: ListChoices,
): Shown {
  const chosen = shown.get(id) ?? [0, PAGING];
  const inGroup = at === null ? -1 : at - first;
  if (
    inGroup < 0 ||
    inGroup >= count ||
    (inGroup >= chosen[0] && inGroup < chosen[1])
  )
    return chosen;
  const from = Math.floor(inGroup / PAGING) * PAGING;
  return [from, from + PAGING];
}

function hitRows(group: HitGroup, [from, to]: Shown): readonly ListRow[] {
  const { id, first, count } = group;
  const end = Math.min(to, count);
  const rows: ListRow[] = [];
  if (from > 0)
    rows.push({
      kind: "earlier",
      id: `${id}-earlier`,
      groupId: id,
      count: PAGING,
      shown: [from - PAGING, to],
    });
  for (let index = first + from; index < first + end; index++)
    rows.push({ kind: "hit", id: `hit-${index}`, index });
  if (end < count)
    rows.push({
      kind: "more",
      id: `${id}-more`,
      groupId: id,
      count: Math.min(PAGING, count - end),
      shown: [from, to + PAGING],
    });
  return rows;
}

export function rowsOf(
  {
    groups,
    offered,
    at,
  }: {
    readonly groups: readonly HitGroup[];
    readonly offered: readonly OfferedGroup[];
    readonly at: number | null;
  },
  choices: ListChoices,
  { allFolded }: { readonly allFolded: boolean },
): readonly ListRow[] {
  const rows: ListRow[] = [];
  for (const group of offered) {
    if (group.rows.length === 0) continue;
    const isOpen = choices.open.get(group.id) ?? !(allFolded || group.isLate);
    rows.push({
      kind: "group",
      id: group.id,
      group,
      count: group.rows.length,
      isOpen,
    });
    if (isOpen)
      for (const row of group.rows)
        rows.push({ kind: "offered", id: `${group.id}-${row.id}`, row });
  }
  for (const group of groups) {
    const { first, count } = group;
    const hasCurrent = at !== null && at >= first && at < first + count;
    const isOpen =
      choices.open.get(group.id) ??
      (hasCurrent ||
        !(allFolded || group.isReferences || rows.length > FOLD_AFTER_ROWS));
    rows.push({
      kind: "group",
      id: group.id,
      group,
      count: group.count,
      isOpen,
    });
    if (isOpen) rows.push(...hitRows(group, shownOf(group, at, choices)));
  }
  return rows;
}
