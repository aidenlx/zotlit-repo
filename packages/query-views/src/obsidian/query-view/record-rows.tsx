import type {
  QueryViewRow,
  QueryViewValue,
} from "#worker/item-query/query-view.ts";
import { Fragment, useLayoutEffect, useMemo } from "react";

import {
  useAnnotStore,
  useToggleGroupCollapsed,
} from "@zotlit/annotations/obsidian/annot-view/store.ts";
import { Disclosure } from "@zotlit/obsidian-kit/components/disclosure.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { tapTooltip } from "@zotlit/obsidian-kit/tap-tooltip.ts";
import { TOUCH_MARK } from "@zotlit/obsidian-kit/touch.ts";
import { cn, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import type { FoldedText } from "@zotlit/shared/search-fold";
import { searchFold } from "@zotlit/shared/search-fold";

import { MatchList } from "./matches-cell.tsx";
import { recordsOf, useQueryViewState } from "./model.ts";
import type { LiteratureNotes, VaultHost, VaultValue } from "./table-notes.ts";
import type { CellContentModel } from "./value-text.ts";
import { cellContentModel, shownCellText } from "./value-text.ts";
import {
  VaultCellContent,
  shownVaultText,
  useVaultVersion,
} from "./vault-cell.tsx";
import type { PropertyEntry } from "./view-properties.ts";
import { useViewProperties } from "./view-properties.ts";
import type { QueryView } from "./view.tsx";

import { vaultName } from "#core/query-view/query-file.ts";

export interface ShownRecord {
  readonly row: QueryViewRow;
  readonly group?: { readonly key: string; readonly label: string };
}

export interface RecordGroup {
  readonly key: string | null;
  readonly label: string | null;
  readonly collapsed: boolean;
  readonly rows: readonly RecordCells[];
}

export type GroupEntry =
  | {
      readonly kind: "heading";
      readonly key: string;
      readonly group: RecordGroup;
    }
  | {
      readonly kind: "row";
      readonly key: string;
      readonly group: RecordGroup;
      readonly record: RecordCells;
      readonly at: number;
    };

export function groupEntries(groups: readonly RecordGroup[]): GroupEntry[] {
  const entries: GroupEntry[] = [];
  groups.forEach((group, groupIndex) => {
    const prefix = `${groupIndex}\n${group.key ?? ""}`;
    if (group.key !== null)
      entries.push({ kind: "heading", key: prefix, group });
    if (group.collapsed) return;
    group.rows.forEach((record, at) =>
      entries.push({
        kind: "row",
        key: `${prefix}\n${record.row.indexedKey}\n${at}`,
        group,
        record,
        at,
      }),
    );
  });
  return entries;
}

export interface RecordCells {
  readonly row: QueryViewRow;
  readonly cells: readonly string[];
  readonly vault: readonly (VaultValue | null)[];
}

export function recordCells(
  row: QueryViewRow,
  properties: readonly Pick<PropertyEntry, "path">[],
  {
    notes,
    host,
  }: {
    notes: Pick<LiteratureNotes, "read" | "propertyType">;
    host: VaultHost | null;
  },
): Pick<RecordCells, "cells" | "vault"> {
  const vault = properties.map(({ path }) => {
    const name = vaultName(path);
    return name === null ? null : notes.read(row.indexedKey, name, host);
  });
  const cells = properties.map(({ path }, at) => {
    const name = vaultName(path);
    const value = vault[at];
    return name !== null && value
      ? shownVaultText(
          notes.propertyType(name, value.note ? value.value : null),
          value,
        )
      : shownCellText(path, row.values[path]);
  });
  return { cells, vault };
}

export function searchNeedle(query: string): FoldedText {
  return searchFold(query.trim());
}

export function searchFinds(
  cells: readonly string[],
  needle: FoldedText,
): boolean {
  return (
    needle === "" || cells.some((text) => searchFold(text).includes(needle))
  );
}

export function useRecordGroups(view: QueryView): {
  properties: readonly PropertyEntry[];
  groups: readonly RecordGroup[];
} {
  const columns = useViewProperties(view)?.visible;
  const records = useQueryViewState(view, recordsOf);
  useLayoutEffect(() => view.drewRecords(records), [view, records]);
  const query = searchNeedle(useAnnotStore((s) => s.filterQuery));
  const collapsed = useAnnotStore((s) => s.collapsedGroups);
  const { literatureNotes: notes } = view.tableDeps;
  const vaultVersion = useVaultVersion(notes);
  return useMemo(() => {
    const _vaultVersion = vaultVersion;
    const properties = columns ?? [];
    const host = view.vaultHost();
    const groups: {
      key: string | null;
      label: string | null;
      collapsed: boolean;
      rows: RecordCells[];
    }[] = [];
    for (const { row, group } of records) {
      const { cells, vault } = recordCells(row, properties, { notes, host });
      if (!searchFinds(cells, query)) continue;
      const key = group?.key ?? null;
      let last = groups.at(-1);
      if (!last || last.key !== key) {
        last = {
          key,
          label: group?.label ?? null,
          collapsed: key !== null && collapsed.has(key),
          rows: [],
        };
        groups.push(last);
      }
      last.rows.push({ row, cells, vault });
    }
    return { properties, groups };
  }, [columns, records, query, collapsed, notes, view, vaultVersion]);
}

export const HEADING_ESTIMATE = 38;

export function RecordGroupHeading({ group }: { group: RecordGroup }) {
  const toggle = useToggleGroupCollapsed();
  if (group.key === null) return null;
  const key = group.key;
  return (
    <div
      data-query-group={key}
      data-collapsed={group.collapsed ? "" : undefined}
      className="zt:mt-2 zt:first:mt-0"
    >
      <Disclosure
        variant="heading"
        open={!group.collapsed}
        onOpenChange={() => toggle(key)}
      >
        <span className="zt:truncate">{group.label}</span>
      </Disclosure>
    </div>
  );
}

export function RecordCell({
  record: { row, cells, vault },
  properties,
  at,
}: {
  record: RecordCells;
  properties: readonly PropertyEntry[];
  at: number;
}) {
  const value = vault[at];
  if (value)
    return cells[at] === "" && value.note ? null : (
      <VaultCellContent value={value} text={cells[at]!} />
    );
  const { path } = properties[at]!;
  if (path === "matches") return <MatchList value={row.values[path]} />;
  return <CellContent value={row.values[path]} text={cells[at]!} />;
}

export function CellContent({
  value,
  text,
}: {
  value: QueryViewValue | undefined;
  text: string;
}) {
  return <CellContentPart model={cellContentModel(value, text)} />;
}

function CellContentPart({ model }: { model: CellContentModel }) {
  if (model.kind === "error")
    return (
      <span
        role="img"
        className={cn(
          "zt:inline-flex zt:items-center zt:align-middle zt:text-(--text-error)",
          TOUCH_MARK(),
        )}
        data-query-error={model.code}
        {...tooltipAttrs(model.message)}
        {...tapTooltip(model.message)}
      >
        <Icon name="alert-triangle" size="xs" />
      </span>
    );
  if (model.kind === "text") return model.text;
  return (
    <>
      {model.entries.map((entry, at) => (
        <Fragment key={at}>
          {at > 0 && ", "}
          <CellContentPart model={entry} />
        </Fragment>
      ))}
    </>
  );
}
