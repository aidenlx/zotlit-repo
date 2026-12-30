import type { QueryFileView } from "#core/query-view/query-file.ts";

import { GroupEditor } from "./group-control.tsx";
import { groupsOf, rankedOf, shownView, useQueryViewState } from "./model.ts";
import { groupOptions } from "./properties.ts";
import { nameableGroups } from "./rows.ts";
import { SortEditor } from "./sort-control.tsx";
import { useVaultPropertyNames } from "./vault-cell.tsx";
import { viewSortOptions } from "./vault-sort.ts";
import { ordersByRelevance, useViewProperties } from "./view-properties.ts";
import type { QueryView } from "./view.tsx";

export function useViewSort(view: QueryView): {
  readonly current: QueryFileView;
  readonly ranked: boolean;
  readonly bestMatchFirst: boolean;
} | null {
  const current = useQueryViewState(view, shownView);
  const ranked = useQueryViewState(view, rankedOf);
  if (!current) return null;
  return {
    current,
    ranked,
    bestMatchFirst: !ranked && ordersByRelevance(current),
  };
}

export function SortPanel({ view }: { view: QueryView }) {
  const sort = useViewSort(view);
  const { literatureNotes } = view.tableDeps;
  const names = useVaultPropertyNames(literatureNotes);
  const properties = useViewProperties(view, names);
  if (!sort || !properties) return null;
  const { current, bestMatchFirst } = sort;
  const labelOf = (path: string) => properties.entry(path).label;
  return (
    <SortEditor
      value={current.sort ?? []}
      bestMatchFirst={bestMatchFirst}
      options={viewSortOptions(current.from, names, {
        labelOf,
        typeOf: (name) => literatureNotes.propertyType(name),
      })}
      unused={properties.unused.sort}
      labelOf={labelOf}
      onChange={(next) =>
        view.document.editView({ sort: next.length > 0 ? next : undefined })
      }
    />
  );
}

export function GroupPanel({
  view,
  naming = true,
}: {
  view: QueryView;
  naming?: boolean;
}) {
  const current = useQueryViewState(view, shownView);
  const groups = useQueryViewState(view, groupsOf);
  const properties = useViewProperties(view);
  if (!current || !properties) return null;
  const labelOf = (path: string) => properties.entry(path).label;
  return (
    <GroupEditor
      value={{ groupBy: current.groupBy, groupOrder: current.groupOrder }}
      options={groupOptions(current.from, labelOf)}
      unused={properties.unused.groupBy !== null}
      labelOf={labelOf}
      groups={groups}
      onChange={(next) =>
        view.document.editView({
          groupBy: next.groupBy,
          groupOrder: next.groupOrder,
        })
      }
      nameable={naming ? nameableGroups(current, groups) : []}
      onName={(group, name) => view.document.nameGroup(group, name)}
    />
  );
}
