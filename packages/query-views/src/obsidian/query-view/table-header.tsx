import type {
  ColumnSizes,
  QueryFileDataset,
} from "#core/query-view/query-file.ts";
import type { DefaultColumnWidth } from "#core/query-view/table-columns.ts";
import { Menu, displayTooltip } from "obsidian";
import type { CSSProperties, DragEvent, MouseEvent, PointerEvent } from "react";
import { useEffect, useRef } from "react";

import { useObsidianApp } from "@zotlit/obsidian-kit/app-context.ts";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { menuAfterStillDrag } from "@zotlit/obsidian-kit/menu.ts";
import { useIsPhone } from "@zotlit/obsidian-kit/phone-store.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { pointerDrag } from "@zotlit/obsidian-kit/pointer-drag.ts";
import { tapTooltip } from "@zotlit/obsidian-kit/tap-tooltip.ts";
import { TOUCH_MARK } from "@zotlit/obsidian-kit/touch.ts";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ColumnMenuAction } from "./column-menu.ts";
import { columnMenuEdit, columnMenuEntries } from "./column-menu.ts";
import type { ColumnPropertyHandle } from "./column-property-popover.tsx";
import { ColumnPropertyPopover } from "./column-property-popover.tsx";
import { rankedOf, shownView, useQueryViewState } from "./model.ts";
import { groupOptions } from "./properties.ts";
import { propertyIcon } from "./property-icon.ts";
import { useVaultPropertyNames, useVaultVersion } from "./vault-cell.tsx";
import { viewSortOptions } from "./vault-sort.ts";
import type { ViewProperties } from "./view-properties.ts";
import { fieldHint, viewProperties } from "./view-properties.ts";
import type { QueryView } from "./view.tsx";
import "./table-header.css";

import {
  defaultColumnWidth,
  dropGap,
  gapMove,
  headerSort,
  toggledSortDirection,
  resizedWidth,
  withColumnWidth,
} from "#core/query-view/table-columns.ts";
import { ExpanderSpace } from "#obsidian/query-view/expander-space.tsx";
import { moved } from "#obsidian/query-view/reorder.tsx";

export interface HeaderClasses {
  readonly gutter: string;
  readonly cell: string;
  readonly first: string;
  readonly later: string;
  readonly width: Readonly<Record<DefaultColumnWidth, string>>;
  readonly filler: string;
}

const BLANK =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=";

function startDrag(event: DragEvent<HTMLElement>): void {
  const doc = event.currentTarget.doc;
  const transfer = event.dataTransfer;
  transfer.effectAllowed = "move";
  transfer.setData("text/plain", "");
  const image = doc.win.createEl("img");
  image.src = BLANK;
  doc.body.append(image);
  transfer.setDragImage(image, 0, 0);
  // oxlint-disable-next-line zotlit-obsidian/no-timer-yield -- the browser copies the drag image after dragstart returns; one deferral, not a loop.
  doc.win.setTimeout(() => image.remove(), 0);
  doc.body.classList.add("is-grabbing");
}

interface DragHandlers {
  over: (event: globalThis.DragEvent) => boolean;
  drop: (event: globalThis.DragEvent) => boolean;
  done: (dropped: boolean) => void;
}

function followDrag(
  source: HTMLElement,
  controller: AbortController,
  handlers: DragHandlers,
): void {
  const { doc, win } = source;
  const { signal } = controller;
  const options = { capture: true, signal };
  let dropped = false;
  signal.addEventListener(
    "abort",
    () => {
      doc.body.classList.remove("is-grabbing");
      handlers.done(dropped);
    },
    { once: true },
  );
  const over = (event: globalThis.DragEvent) => {
    if (!handlers.over(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  };
  win.addEventListener("dragover", over, options);
  win.addEventListener("dragenter", over, options);
  win.addEventListener(
    "drop",
    (event) => {
      dropped = handlers.drop(event);
      controller.abort();
    },
    options,
  );
  const end = () => controller.abort();
  source.addEventListener("dragend", end, { signal });
  win.addEventListener("dragend", end, options);
}

const ENTRY: Record<ColumnMenuAction, { title: () => string; icon: string }> = {
  hide: { title: m.query_view_table_hide_column, icon: "lucide-eye-off" },
  group: { title: m.query_view_table_group_by, icon: "lucide-layout-list" },
  "move-left": {
    title: m.query_view_table_move_column_left,
    icon: "lucide-arrow-left",
  },
  "move-right": {
    title: m.query_view_table_move_column_right,
    icon: "lucide-arrow-right",
  },
  resize: {
    title: m.query_view_table_resize_column,
    icon: "lucide-move-horizontal",
  },
  "reset-width": {
    title: m.query_view_table_reset_column_width,
    icon: "lucide-rotate-ccw",
  },
  "sort-asc": {
    title: m.query_view_table_sort_az,
    icon: "lucide-arrow-down-wide-narrow",
  },
  "sort-desc": {
    title: m.query_view_table_sort_za,
    icon: "lucide-arrow-up-narrow-wide",
  },
  "clear-sort": {
    title: m.query_view_table_clear_sort,
    icon: "lucide-eraser",
  },
  "edit-property": {
    title: m.query_view_table_edit_property,
    icon: "lucide-pencil",
  },
  "edit-formula": {
    title: m.query_view_table_edit_formula,
    icon: "lucide-pencil",
  },
};

/** WebKit on iOS sends the click of a drag some time after `pointerup`, so the wait ends at the next press. */
function swallowClick(win: Window): void {
  const ended = new AbortController();
  const options = { capture: true, signal: ended.signal };
  win.addEventListener(
    "click",
    (click) => {
      click.preventDefault();
      click.stopPropagation();
      ended.abort();
    },
    options,
  );
  for (const next of ["pointerdown", "keydown"] as const)
    win.addEventListener(next, () => ended.abort(), options);
}

function markResizer(th: HTMLElement): void {
  const handle = th.querySelector<HTMLElement>("[data-query-column-resizer]");
  if (!handle) return;
  handle.scrollIntoView({ block: "nearest", inline: "nearest" });
  handle.classList.add("is-active");
  displayTooltip(handle, m.query_view_table_resize_column_touch());
  handle.win.addEventListener(
    "pointerdown",
    () => handle.classList.remove("is-active"),
    { capture: true, once: true },
  );
}

function minColumnWidth(el: HTMLElement): number {
  return Number.parseFloat(
    el.win
      .getComputedStyle(el)
      .getPropertyValue("--bases-table-column-min-width"),
  );
}

const isRTL = (el: HTMLElement) =>
  el.win.getComputedStyle(el).direction === "rtl";

const SIZED = lazyClasses(() =>
  cn(
    "zt:w-(--zt-column-width) zt:min-w-(--zt-column-width) zt:max-w-(--zt-column-width)",
  ),
);

const COLUMN_WIDTH = "--zt-column-width";

function markSized(th: HTMLTableCellElement, sized: boolean): void {
  if (sized) th.dataset.sized = "";
  else delete th.dataset.sized;
}

const sizedMark = (
  sizes: ColumnSizes | undefined,
  path: string,
): "" | undefined => (sizes?.[path] === undefined ? undefined : "");

function showWidth(th: HTMLTableCellElement, width: number): void {
  markSized(th, true);
  th.style.setProperty(COLUMN_WIDTH, `${width}px`);
}

const LABEL = lazyClasses(() =>
  cn("zt:flex zt:w-0 zt:min-w-full zt:items-center zt:gap-1"),
);

const DROP_LINE = lazyClasses(() =>
  cn(
    "table-drag-target mod-col zt-column-drop-line zt:start-(--zt-drop-x) zt:top-(--zt-drop-top) zt:h-(--zt-drop-height) zt:transition-all zt:duration-75 zt:ease-in",
  ),
);

export function TableHeader({
  view,
  properties,
  dataset,
  scroller,
  classes,
  sizes,
}: {
  view: QueryView;
  properties: ViewProperties;
  dataset: QueryFileDataset;
  scroller: HTMLElement | null;
  classes: HeaderClasses;
  sizes: ColumnSizes | undefined;
}) {
  const app = useObsidianApp();
  const columns = properties.visible;
  const editable = view.canSave;
  const resizable = editable && view.can.columnWidth;
  const { literatureNotes } = view.tableDeps;
  useVaultVersion(literatureNotes);
  const vaultNames = useVaultPropertyNames(literatureNotes);
  const ranked = useQueryViewState(view, rankedOf);
  const sort = useQueryViewState(view, (s) => s.saved?.sort);
  const sortable = (path: string): boolean =>
    !ranked &&
    viewSortOptions(view.state.getState().saved?.from, vaultNames, {
      labelOf: (named) => named,
      typeOf: (name) => literatureNotes.propertyType(name),
    }).some((option) => option.path === path);
  const isPhone = useIsPhone();
  const editor = useRef<ColumnPropertyHandle>(null);
  const drag = useRef<AbortController | null>(null);
  useEffect(() => () => drag.current?.abort(), []);
  const begin = (): AbortController => {
    drag.current?.abort();
    const controller = new AbortController();
    drag.current = controller;
    return controller;
  };

  const headerCells = (row: Element) => [
    ...row.querySelectorAll<HTMLElement>(":scope > th[data-query-column]"),
  ];

  const moveColumn = (event: DragEvent<HTMLElement>, path: string) => {
    const th = event.currentTarget;
    const row = th.parentElement!;
    const box = scroller;
    const table = th.closest("table");
    if (!box || !table) return;
    const controller = begin();
    startDrag(event);
    const line = th.doc.win.createDiv();
    line.className = DROP_LINE();
    th.dataset.dragging = "";
    const place = (clientX: number) => {
      const cells = headerCells(row);
      const from = cells.findIndex((cell) => cell.dataset.queryColumn === path);
      const first = cells[0];
      if (from < 0 || !first) return null;
      const rtl = isRTL(row);
      const start = first.getBoundingClientRect();
      const widths = cells.map((cell) => cell.getBoundingClientRect().width);
      const gap = dropGap(
        widths,
        from,
        rtl ? start.right - clientX : clientX - start.left,
      );
      const run = widths.slice(0, gap).reduce((sum, w) => sum + w, 0);
      return {
        paths: cells.map((cell) => cell.dataset.queryColumn!),
        from,
        gap,
        edge: rtl ? start.right - run : start.left + run,
        rtl,
      };
    };
    followDrag(th, controller, {
      over: (over) => {
        const at = table.contains(over.targetNode) ? place(over.clientX) : null;
        if (!at) {
          line.remove();
          return false;
        }
        const frame = box.getBoundingClientRect();
        const x = at.rtl
          ? frame.right - box.clientLeft - at.edge - box.scrollLeft
          : at.edge - frame.left - box.clientLeft + box.scrollLeft;
        if (!line.isConnected) box.append(line);
        line.style.setProperty("--zt-drop-x", `${x}px`);
        line.style.setProperty("--zt-drop-top", `${box.scrollTop}px`);
        line.style.setProperty("--zt-drop-height", `${box.clientHeight}px`);
        return true;
      },
      drop: (drop) => {
        if (!table.contains(drop.targetNode)) return false;
        drop.preventDefault();
        const at = place(drop.clientX);
        const state = view.state.getState();
        const shown = shownView(state);
        if (!at || !shown) return true;
        const current = viewProperties(state.file, shown);
        const order = current.visible.map((entry) => entry.path);
        if (order.join("\0") !== at.paths.join("\0")) return true;
        const to = gapMove(at.from, at.gap);
        if (to !== null)
          view.document.editView({
            order: current.orderOf(moved(order, at.from, to)),
          });
        return true;
      },
      done: () => {
        line.remove();
        delete th.dataset.dragging;
      },
    });
  };

  const resizeColumn = (event: PointerEvent<HTMLElement>, path: string) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const th = handle.closest("th")!;
    const before = {
      sized: th.dataset.sized,
      width: th.style.getPropertyValue(COLUMN_WIDTH),
    };
    const start = th.getBoundingClientRect().width;
    const min = minColumnWidth(th);
    const direction = isRTL(th) ? "rtl" : "ltr";
    const widthAt = (delta: number) =>
      resizedWidth({ start, delta, direction, min });
    let saved = false;
    pointerDrag({
      app,
      press: event,
      handle,
      cursor: RESIZING,
      controller: begin(),
      move: (delta) => showWidth(th, widthAt(delta)),
      drop: (delta) => {
        const width = widthAt(delta);
        saved = true;
        swallowClick(th.win);
        showWidth(th, width);
        const current = view.state.getState().saved?.columnSize;
        if (current?.[path] !== width)
          view.document.editView({
            columnSize: withColumnWidth(current, path, width),
          });
      },
      end: () => {
        if (saved) return;
        if (before.sized === undefined) markSized(th, false);
        th.style.setProperty(COLUMN_WIDTH, before.width);
      },
    });
  };

  const resetColumn = (path: string) => {
    if (sizes?.[path] === undefined) return;
    view.document.editView({
      columnSize: withColumnWidth(sizes, path, null),
    });
  };

  const columnMenu = (event: MouseEvent<HTMLElement>, path: string) => {
    event.preventDefault();
    const th = event.currentTarget;
    editor.current?.close();
    const rtl = isRTL(th);
    const { saved: shown } = view.state.getState();
    const dataset = shown?.from;
    const at = columns.findIndex((entry) => entry.path === path);
    const grouping =
      groupOptions(dataset).find(
        (option) => option.path.replace(/\[\]$/, "") === path,
      )?.path ?? null;
    const entries = columnMenuEntries({
      path,
      kind: columns[at]?.kind ?? "field",
      at,
      count: columns.length,
      rtl,
      sized: sizes?.[path] !== undefined,
      touch: Platform.isMobile,
      can: view.can,
      sortable: sortable(path),
      sort: shown?.sort ?? [],
      groupBy: shown?.groupBy,
      grouping,
    });

    const run = (action: ColumnMenuAction) => {
      const state = view.state.getState();
      const now = shownView(state);
      if (!now) return;
      switch (action) {
        case "edit-property":
        case "edit-formula":
          editor.current?.open(th, path);
          return;
        case "resize":
          markResizer(th);
          return;
        default: {
          const edit = columnMenuEdit({
            action,
            file: state.file,
            view: now,
            path,
            grouping,
            rtl,
          });
          if (edit) view.document.editView(edit);
          return;
        }
      }
    };

    const menu = new Menu();
    for (const [index, group] of entries.entries()) {
      if (index > 0) menu.addSeparator();
      for (const { action, disabled, checked } of group)
        menu.addItem((item) => {
          item
            .setTitle(ENTRY[action].title())
            .setIcon(ENTRY[action].icon)
            .onClick(() => run(action));
          if (disabled) item.setDisabled(true);
          if (checked !== undefined) item.setChecked(checked);
          if (action === "clear-sort") item.setWarning(true);
        });
    }
    menu.setParentElement(th).showAtMouseEvent(event.nativeEvent);
  };

  const toggleSort = (event: MouseEvent<HTMLElement>, path: string) => {
    if (event.defaultPrevented || event.button !== 0) return;
    event.preventDefault();
    const now = view.state.getState().saved;
    if (!now || !sortable(path)) return;
    const current = now.sort ?? [];
    view.document.editView({
      sort: headerSort(current, path, toggledSortDirection(current, path)),
    });
  };

  const { gutter, cell, first, later, width: defaults, filler } = classes;
  return (
    <tr className="zt:text-start">
      <th className={gutter}>
        <ExpanderSpace />
        {editable && view.can.propertyPages && (
          <ColumnPropertyPopover
            view={view}
            properties={properties}
            handle={editor}
          />
        )}
      </th>
      {columns.map((property, at) => {
        const width = sizes?.[property.path];
        const icon = propertyIcon(dataset, property, (name) =>
          literatureNotes.propertyType(name),
        );
        const sorted = ranked
          ? undefined
          : sort?.find((entry) => entry.property === property.path);
        const label = cn(LABEL(), sorted && SORTED_LABEL());
        const hint = fieldHint(property.path);
        const name = (
          <span className={cn("zt:truncate", sorted && SORTED_NAME())}>
            {property.label}
          </span>
        );
        return (
          <th
            key={property.path}
            className={cn(
              "zt:group/column",
              cell,
              at === 0 ? first : later,
              defaults[
                defaultColumnWidth(property.path, {
                  at,
                  phone: isPhone,
                })
              ],
              SIZED(),
              editable && MOVABLE(),
            )}
            style={
              {
                "--zt-column-width":
                  width === undefined ? undefined : `${width}px`,
              } as CSSProperties
            }
            data-sized={sizedMark(sizes, property.path)}
            data-query-column={property.path}
            data-query-formula-issue={property.issue ?? undefined}
            aria-sort={
              !ranked && sort?.[0]?.property === property.path
                ? sort[0].direction === "ASC"
                  ? "ascending"
                  : "descending"
                : undefined
            }
            draggable={editable || undefined}
            onDragStart={
              editable
                ? (event) => {
                    menuAfterStillDrag(event.nativeEvent);
                    moveColumn(event, property.path);
                  }
                : undefined
            }
            {...(editable && {
              onClick: (event: MouseEvent<HTMLElement>) =>
                Platform.isMobile
                  ? columnMenu(event, property.path)
                  : toggleSort(event, property.path),
              // Android sends contextmenu at the start of each drag, where the menu would end the drag.
              ...(!Platform.isAndroidApp && {
                onContextMenu: (event: MouseEvent<HTMLElement>) =>
                  columnMenu(event, property.path),
              }),
            })}
          >
            {property.issue === null ? (
              <span
                className={label}
                {...(hint !== null && tooltipAttrs(hint))}
              >
                <Icon
                  name={icon}
                  data-query-icon={icon}
                  size="xs"
                  className={cn(
                    "zt:flex zt:shrink-0",
                    editable && "zt:group-hover/column:hidden",
                  )}
                />
                {editable && (
                  <Icon
                    name="lucide-grip-vertical"
                    size="xs"
                    className="zt:hidden zt:shrink-0 zt:group-hover/column:flex"
                  />
                )}
                {name}
              </span>
            ) : (
              <span
                className={cn(label, "zt:text-(--text-error)")}
                {...tooltipAttrs(property.issue)}
              >
                <span
                  className={cn("zt:flex zt:shrink-0", TOUCH_MARK())}
                  {...tapTooltip(property.issue)}
                >
                  <Icon name="alert-triangle" size="xs" />
                </span>
                {name}
              </span>
            )}
            {sorted && (
              <span
                aria-hidden="true"
                className={SORT_MARK()}
                data-query-column-sort={sorted.direction}
              >
                <Icon
                  name={
                    sorted.direction === "ASC"
                      ? "lucide-chevron-up"
                      : "lucide-chevron-down"
                  }
                  size="xs"
                />
              </span>
            )}
            {resizable && (
              <span
                className={RESIZER()}
                data-query-column-resizer={property.path}
                {...tooltipAttrs(m.query_view_table_resize_column_hint())}
                onPointerDown={(event) => resizeColumn(event, property.path)}
                onDragStart={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                }}
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  resetColumn(property.path);
                }}
              />
            )}
          </th>
        );
      })}
      <td
        aria-hidden="true"
        className={cn(cell, filler)}
        data-query-table-filler=""
      />
    </tr>
  );
}

const SORTED_LABEL = lazyClasses(() =>
  cn("zt:[mask-image:var(--bases-table-header-sort-mask)]"),
);

const SORTED_NAME = lazyClasses(() => cn("zt:pe-(--size-4-4)"));

const SORT_MARK = lazyClasses(() =>
  cn(
    "zt:pointer-events-none zt:absolute zt:-top-px zt:end-0 zt:flex zt:h-full zt:items-center zt:pt-(--size-2-1) zt:pe-(--size-2-3) zt:text-muted-foreground",
  ),
);

const MOVABLE = lazyClasses(() =>
  cn("zt:cursor-grab zt:hover:text-foreground zt:data-dragging:opacity-50"),
);

const RESIZING = "zt-is-resizing-column";

const RESIZER = lazyClasses(() =>
  cn(
    "zt:absolute zt:-end-px zt:inset-y-0 zt:z-(--layer-cover) zt:w-2 zt:cursor-col-resize zt:touch-none zt:after:absolute zt:after:inset-y-1 zt:after:end-px zt:after:w-0.5 zt:after:rounded-full zt:hover:after:bg-(--interactive-accent) zt:[&.is-active]:after:inset-y-0 zt:[&.is-active]:after:bg-(--interactive-accent)",
    // The header cell clips the part of the handle beyond its own edge, so the tap area grows into the column.
    "zt:tablet:before:absolute zt:tablet:before:inset-y-0 zt:tablet:before:-start-3.5 zt:tablet:before:end-0 zt:tablet:before:content-['']",
    "zt:[.is-mobile_&.is-active]:before:absolute zt:[.is-mobile_&.is-active]:before:inset-y-0 zt:[.is-mobile_&.is-active]:before:-start-9 zt:[.is-mobile_&.is-active]:before:end-0 zt:[.is-mobile_&.is-active]:before:content-['']",
  ),
);
