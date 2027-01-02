import type { IconName } from "obsidian";
import type { ReactNode } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import type {
  ChooserActionRow,
  ChooserGroup,
} from "@zotlit/obsidian-kit/components/chooser-logic.ts";
import {
  Chooser,
  useChooserPage,
  useChooserOpenPage,
} from "@zotlit/obsidian-kit/components/chooser.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import type { PinnedPopoverHandle } from "@zotlit/obsidian-kit/components/pinned-popover.tsx";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { FilterDrafts } from "./filter-drafts.ts";
import { FilterPanel, useFilterCount } from "./filter-popover.tsx";
import { defaultsOf, useQueryViewState } from "./model.ts";
import {
  PropertiesPage,
  PropertiesPanel,
  useViewOrder,
} from "./properties-menu.tsx";
import { groupOptions } from "./properties.ts";
import { CountText, ResultsPanel } from "./results-menu.tsx";
import type { FieldBar } from "./search-control.tsx";
import { GroupPanel, SortPanel, useViewSort } from "./sort-group-panels.tsx";
import type { DisplayPage } from "./toolbar.ts";
import { displayPages } from "./toolbar.ts";
import { usedSort } from "./view-properties.ts";
import type { QueryView } from "./view.tsx";

import { ToolbarButtonContent } from "#obsidian/query-view/toolbar-button.tsx";

const PAGES: Readonly<
  Record<DisplayPage, { readonly icon: IconName; readonly name: () => string }>
> = {
  filter: { icon: "list-filter", name: m.query_view_filter },
  sort: { icon: "arrow-up-down", name: m.query_view_sort },
  group: { icon: "layout-list", name: m.query_view_group },
  properties: { icon: "list", name: m.query_view_properties },
  results: { icon: "text", name: m.query_view_results_menu },
};

const PAGE_PREFIX = "display:";

const isDisplayPage = (name: string): name is DisplayPage => name in PAGES;

function displayPageOf(page: string): DisplayPage | null {
  const name = page.startsWith(PAGE_PREFIX)
    ? page.slice(PAGE_PREFIX.length)
    : "";
  return isDisplayPage(name) ? name : null;
}

export function DisplayMenu({
  view,
  find,
}: {
  view: QueryView;
  find: FieldBar;
}) {
  const sort = useViewSort(view);
  const shown = useViewOrder(view);
  const conditions = useFilterCount(view);
  useQueryViewState(view, defaultsOf);
  const [drafts] = useState(() => new FilterDrafts());
  const popup = useRef<PinnedPopoverHandle>(null);
  if (!sort || !shown) return null;
  const set = view.setByResearcher(sort.current);
  const active =
    conditions > 0 ||
    set.sort.length > 0 ||
    set.limit !== undefined ||
    sort.current.groupBy !== undefined;
  const panels: Readonly<Record<DisplayPage, () => ReactNode>> = {
    filter: () => <FilterPanel view={view} drafts={drafts} />,
    sort: () => <SortPanel view={view} />,
    group: () => <GroupPanel view={view} />,
    properties: () => <PropertiesPanel view={view} />,
    results: () => (
      <ResultsPanel
        view={view}
        find={find}
        close={() => popup.current?.hide()}
      />
    ),
  };
  return (
    <Chooser value={shown.order} onValueChange={shown.setOrder}>
      <Chooser.Trigger
        ref={find.buttonRef}
        variant="toolbar"
        className="zt:ms-auto"
        aria-label={m.query_view_display()}
        data-active={active ? "" : undefined}
        data-query-toolbar="display"
      >
        <ToolbarButtonContent icon="settings" label={m.query_view_display()} />
      </Chooser.Trigger>
      <Chooser.Popup handle={popup}>
        <Header title={m.query_view_display()} />
        <PageList view={view} />
        <Chooser.Page className="zt:flex-1">
          {(page) => {
            const name = displayPageOf(page);
            if (name === null)
              return <PropertiesPage view={view} page={page} />;
            return (
              <>
                <Header title={PAGES[name].name()} />
                <div
                  className="zt:flex zt:min-h-0 zt:flex-1 zt:flex-col"
                  data-query-popover={name}
                >
                  {panels[name]()}
                </div>
              </>
            );
          }}
        </Chooser.Page>
      </Chooser.Popup>
      <ResumeFilter view={view} />
    </Chooser>
  );
}

function ResumeFilter({ view }: { view: QueryView }) {
  const open = useChooserOpenPage();
  useLayoutEffect(() => {
    if (view.filterOpen) open(`${PAGE_PREFIX}filter`);
  }, [view, open]);
  return null;
}

function Header({ title }: { title: string }) {
  return (
    <Chooser.PageHeader
      title={title}
      backLabel={m.query_view_back()}
      closeLabel={m.query_view_close()}
    />
  );
}

function PageList({ view }: { view: QueryView }) {
  const { openPage } = useChooserPage();
  const { can } = view;
  const groups = useMemo<ChooserGroup<ChooserActionRow>[]>(
    () =>
      displayPages(can).map((pages) => ({
        items: pages.map((page) => ({
          id: page,
          label: PAGES[page].name(),
          action: () => openPage(`${PAGE_PREFIX}${page}`),
        })),
      })),
    [can, openPage],
  );
  const sort = useViewSort(view);
  const shown = useViewOrder(view);
  const conditions = useFilterCount(view);
  if (!sort || !shown) return null;
  const { current } = sort;
  const labelOf = (path: string) => shown.properties.entry(path).label;
  const values: Readonly<Record<DisplayPage, ReactNode>> = {
    filter: conditions > 0 && conditions,
    sort: sort.bestMatchFirst
      ? m.query_view_display_best_match()
      : usedSort(current)
          .map(
            ({ property, direction }) =>
              `${labelOf(property)} ${direction === "ASC" ? "↑" : "↓"}`,
          )
          .join(" · "),
    group: groupOptions(current.from, labelOf).find(
      ({ path }) => path === current.groupBy?.property,
    )?.label,
    properties: shown.order.length,
    results: <CountText view={view} />,
  };
  return (
    <Chooser.List groups={groups} label={m.query_view_display()}>
      {({ id, label }) =>
        isDisplayPage(id) && (
          <Chooser.Action
            key={id}
            id={id}
            icon={PAGES[id].icon}
            data-query-display={id}
            end={
              <span className="zt:flex zt:max-w-2/3 zt:items-center zt:gap-(--size-4-1) zt:text-sm zt:text-muted-foreground">
                <span className="zt:truncate">{values[id]}</span>
                <Icon name="chevron-right" size="s" className="zt:shrink-0" />
              </span>
            }
          >
            {label}
          </Chooser.Action>
        )
      }
    </Chooser.List>
  );
}
