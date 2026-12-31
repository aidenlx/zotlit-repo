import type { ValuePlace } from "#core/search-input/caret.ts";
import type {
  Cell,
  CollectionCell,
  ColorCell,
  KeyRow,
  PopupBody,
  ValueRow,
  YearChart,
} from "#core/search-input/popup.ts";
import type {
  QuickSpan,
  TypedSpan,
  YearCursor,
  YearHint,
} from "#core/search-input/year.ts";
import type { CSSProperties, PointerEvent, ReactNode, RefObject } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { surface } from "@zotlit/obsidian-kit/components/surface.tsx";
import { useIsPhone } from "@zotlit/obsidian-kit/phone-store.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import { annotationColorLabel } from "@zotlit/plugin-kernel/annotation-colors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SearchKey, YearSpan } from "@zotlit/shared/search-string";
import { sidePlace } from "@zotlit/ui/side-place.ts";

import type { OpenPopup } from "./use-completion.ts";
import { colorHex } from "./use-completion.ts";

import { creatorsText } from "#core/creators-text.ts";
import {
  needsPdfText,
  readingPdfsText,
} from "#core/search-input/citations-text.ts";
import { CHART } from "#core/search-input/popup.ts";
import {
  cursorSpan,
  meetsSpan,
  papersIn,
  yearBars,
  yearTicks,
} from "#core/search-input/year.ts";

const ROW = lazyClasses(() =>
  cn(
    "zt:flex zt:min-h-7 zt:w-full zt:cursor-(--cursor) zt:items-center zt:gap-2 zt:rounded-sm zt:px-2 zt:text-sm zt:text-foreground zt:hover:bg-(--background-modifier-hover) zt:data-active:bg-(--background-modifier-hover) zt:data-reached:shadow-focus-inset zt:[.is-phone_&]:min-h-(--touch-size-s)",
  ),
);
const NOTE = lazyClasses(() => cn("zt:text-xs zt:text-(--text-muted)"));
const COUNT = lazyClasses(() =>
  cn(
    "zt:ms-auto zt:shrink-0 zt:ps-2 zt:text-xs zt:text-(--text-muted) zt:tabular-nums",
  ),
);
const LINE = lazyClasses(() =>
  cn("zt:px-2 zt:py-1.5 zt:text-xs zt:leading-snug zt:text-(--text-muted)"),
);
/** A short read ends before its line comes into view. */
const LATE = lazyClasses(() =>
  cn(
    "zt:transition-opacity zt:delay-300 zt:duration-150 zt:starting:opacity-0",
  ),
);
/** The height cuts a row, which shows that there are more. */
const SCROLL = lazyClasses(() =>
  cn(
    "zt:max-h-(--zt-popup-height) zt:overflow-y-auto zt:overscroll-contain zt:scroll-py-1",
  ),
);

const papersText = (papers: number) =>
  m.search_completion_papers({ papers, papersText: papers.toLocaleString() });

function Count({ papers }: { papers: number }) {
  return (
    <span className={COUNT()}>
      <span aria-hidden>{papers.toLocaleString()}</span>
      <span className="zt:sr-only">, {papersText(papers)}</span>
    </span>
  );
}

interface CellProps {
  readonly cell: (cell: Cell) => {
    readonly id: string;
    /** The cell that Enter takes. */
    readonly "data-active": "" | undefined;
    /** The same cell, once the person reached it: with a key, or with a press after which the popup stayed. */
    readonly "data-reached": "" | undefined;
    readonly "aria-selected": boolean;
    readonly onClick: () => void;
  };
}

const KEY_NOTES: { readonly [Key in SearchKey]: () => string } = {
  tag: m.search_completion_key_tag,
  author: m.search_completion_key_author,
  year: m.search_completion_key_year,
  type: m.search_completion_key_type,
  collection: m.search_completion_key_collection,
  color: m.search_completion_key_color,
  cites: m.search_completion_key_cites,
  citedby: m.search_completion_key_citedby,
};

function KeyRows({ rows, cell }: CellProps & { rows: readonly KeyRow[] }) {
  return rows.map((row) => (
    <div key={row.id} role="option" {...cell(row)} className={ROW()}>
      <span className="zt:shrink-0">
        {row.excluded ? "-" : ""}
        {row.key === null ? "" : `${row.key}:`}
      </span>
      <span className={cn(NOTE(), "zt:truncate")}>
        {row.key === null
          ? m.search_completion_key_exclude()
          : KEY_NOTES[row.key]()}
      </span>
    </div>
  ));
}

function noteText({ note }: ValueRow): string | null {
  if (note === null) return null;
  switch (note._tag) {
    case "Name":
      return note.name;
    case "Names":
      return m.search_completion_author_names({ count: note.count });
    case "Paper":
      return [creatorsText(note.creators), note.year ?? ""]
        .filter((part) => part !== "")
        .join(" · ");
  }
}

/** A note after a name. A screen reader reads the comma, so the two do not run together. */
function Note({ children }: { children: ReactNode }) {
  return (
    <>
      <span className="zt:sr-only">, </span>
      <bdi className={cn(NOTE(), "zt:ms-2")}>{children}</bdi>
    </>
  );
}

function ValueRows({ rows, cell }: CellProps & { rows: readonly ValueRow[] }) {
  return rows.map((row) => {
    const note = noteText(row);
    if (row.note?._tag === "Paper")
      return (
        <div key={row.id} role="option" {...cell(row)} className={ROW()}>
          <span className="zt:flex zt:min-w-0 zt:flex-col zt:py-1">
            <bdi className="zt:truncate">{row.label}</bdi>
            {note !== "" && (
              <>
                <span className="zt:sr-only">, </span>
                <bdi className={cn(NOTE(), "zt:truncate")}>{note}</bdi>
              </>
            )}
          </span>
          <Count papers={row.papers} />
        </div>
      );
    return (
      <div key={row.id} role="option" {...cell(row)} className={ROW()}>
        <span className="zt:min-w-0 zt:truncate">
          <bdi>{row.label}</bdi>
          {note !== null && <Note>{note}</Note>}
        </span>
        <Count papers={row.papers} />
      </div>
    );
  });
}

const PATH_SEPARATOR = " › ";

function CollectionRows({
  rows,
  tree,
  cell,
  toggle,
}: CellProps & {
  rows: readonly CollectionCell[];
  tree: boolean;
  toggle: (cell: CollectionCell) => void;
}) {
  return rows.map((each) => {
    const { collection, name, depth, expanded } = each.row;
    const parents = collection.path.slice(0, -1);
    const attributes = cell(each);
    return (
      <div
        key={each.id}
        role={tree ? "treeitem" : "option"}
        aria-level={tree ? depth + 1 : undefined}
        aria-expanded={expanded ?? undefined}
        {...attributes}
        onClick={each.pick === null ? () => toggle(each) : attributes.onClick}
        className={cn(
          ROW(),
          each.pick === null && "zt:text-(--text-muted)",
          tree && "zt:ps-[calc(var(--zt-depth)*16px)]",
          tree && "zt:gap-0",
        )}
        style={{ "--zt-depth": depth } as CSSProperties}
      >
        {tree && (
          <span
            aria-hidden
            data-expanded={expanded === true ? "" : undefined}
            className="zt:flex zt:size-6 zt:shrink-0 zt:items-center zt:justify-center zt:text-(--text-muted) zt:data-expanded:rotate-90"
            onClick={(event) => {
              if (expanded === null) return;
              event.stopPropagation();
              toggle(each);
            }}
          >
            {expanded !== null && <Icon name="chevron-right" size={14} />}
          </span>
        )}
        <span className="zt:min-w-0 zt:truncate">
          <bdi>{name}</bdi>
          {!tree && parents.length > 0 && (
            <Note>{parents.join(PATH_SEPARATOR)}</Note>
          )}
        </span>
        <Count papers={collection.papers} />
      </div>
    );
  });
}

const COLOR_CELL = lazyClasses(() =>
  cn(
    "zt:flex zt:min-w-0 zt:cursor-(--cursor) zt:flex-col zt:items-center zt:gap-0.5 zt:rounded-sm zt:border zt:border-transparent zt:px-0.5 zt:py-1.5 zt:text-xs zt:text-foreground zt:hover:bg-(--background-modifier-hover) zt:aria-selected:border-(--text-accent) zt:aria-selected:bg-primary-soft zt:data-reached:shadow-focus-inset zt:aria-disabled:opacity-50",
  ),
);

function ColorCells({
  cells,
  cell,
}: CellProps & { cells: readonly ColorCell[] }) {
  return (
    <div role="presentation" className="zt:grid zt:grid-cols-4 zt:gap-1">
      {cells.map((each) => {
        const disabled = each.papers === 0 && !each.chosen;
        const hex = colorHex(each.color);
        const { onClick, ...attributes } = cell(each);
        return (
          <div
            key={each.id}
            role="option"
            {...attributes}
            aria-selected={each.chosen}
            aria-disabled={disabled || undefined}
            onClick={disabled ? undefined : onClick}
            className={COLOR_CELL()}
          >
            <span
              className="zt:flex zt:size-5 zt:items-center zt:justify-center zt:rounded-full zt:bg-(--zt-swatch-color) zt:text-black zt:ring-1 zt:ring-foreground/20 zt:ring-inset"
              style={{ "--zt-swatch-color": hex } as CSSProperties}
            >
              {each.chosen && <Icon name="check" size={12} strokeWidth={3.5} />}
            </span>
            <span className="zt:max-w-full zt:truncate">
              {annotationColorLabel(hex ?? each.color)}
            </span>
            <span className="zt:text-(--text-muted) zt:tabular-nums">
              <span aria-hidden>{each.papers.toLocaleString()}</span>
              <span className="zt:sr-only">{papersText(each.papers)}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}

const year = String;

function spanLabel({ from, to }: YearSpan): string {
  if (from === null) return m.search_completion_year_until({ year: year(to) });
  if (to === null) return m.search_completion_year_from({ year: year(from) });
  return from === to
    ? year(from)
    : m.search_completion_year_between({ from: year(from), to: year(to) });
}

function typedLabel({ form, span }: TypedSpan): string {
  const from = year(span.from);
  switch (form) {
    case "year":
      return m.search_completion_year_in({ year: from });
    case "decade":
    case "century":
      return m.search_completion_year_decade({ decade: from });
    case "open":
      return m.search_completion_year_open({ year: from });
    case "from":
    case "until":
    case "between":
      return spanLabel(span);
  }
}

function typedNote({ form, span, swapped }: TypedSpan): string | null {
  if (form === "decade" || form === "century")
    return `${year(span.from)}–${year(span.to)}`;
  if (form === "open") return m.search_completion_year_open_note();
  return swapped ? m.search_completion_year_swapped_note() : null;
}

function quickLabel({ form, number }: QuickSpan): string {
  switch (form) {
    case "decade":
      return m.search_completion_year_decade({ decade: year(number) });
    case "this-year":
      return m.search_completion_year_this();
    case "last-years":
      return m.search_completion_year_last({ count: number });
    case "before":
      return m.search_completion_year_before({ year: year(number) });
  }
}

const YEAR_HINTS: { readonly [Hint in YearHint]: () => string } = {
  example: m.search_completion_year_hint_example,
  "last-year": m.search_completion_year_hint_last,
  "four-digits": m.search_completion_year_hint_digits,
};

type Years = Extract<PopupBody, { _tag: "Years" }>;

const percent = (part: number) => `${(part * 100).toFixed(3)}%`;

/** A part of the chart that stands on the years of a span. */
function Band({
  axis,
  span,
  height = 1,
  className,
}: {
  axis: YearChart["axis"];
  span: YearSpan;
  height?: number;
  className: string;
}) {
  const length = axis.to - axis.from + 1;
  const from = span.from ?? axis.from;
  const to = span.to ?? axis.to;
  return (
    <span
      className={cn(
        "zt:absolute zt:left-(--zt-at) zt:w-(--zt-span)",
        className,
      )}
      style={
        {
          "--zt-at": percent((from - axis.from) / length),
          "--zt-span": percent((to - from + 1) / length),
          "--zt-bar": percent(height),
        } as CSSProperties
      }
    />
  );
}

function Chart({
  years,
  chart,
  low,
  reached,
  cell,
  choose,
}: CellProps & {
  years: Years["years"];
  chart: YearChart;
  /** True while rows of a typed year stand under the chart. */
  low: boolean;
  reached: boolean;
  choose: (cursor: YearCursor) => void;
}) {
  const { axis, cursor } = chart;
  const [drag, setDrag] = useState<YearCursor | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const length = axis.to - axis.from + 1;
  const yearAt = (event: PointerEvent<HTMLElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const at = Math.floor(((event.clientX - left) / width) * length);
    return axis.from + Math.min(length - 1, Math.max(0, at));
  };
  const dragged = drag && cursorSpan(drag);
  const chosen = dragged ?? chart.chosen;
  const read =
    dragged ??
    (hover === null
      ? (chart.chosen ?? (reached ? cursorSpan(cursor) : null))
      : { from: hover, to: hover });
  const { onClick: _, ...attributes } = cell(chart);
  const said = chosen ?? cursorSpan(cursor);
  const labelId = `${attributes.id}-label`;
  return (
    <div
      role="option"
      {...attributes}
      aria-selected={chosen !== null}
      aria-labelledby={labelId}
      className="zt:rounded-sm zt:px-2 zt:pt-0.5 zt:pb-1 zt:data-reached:shadow-focus-inset"
    >
      <span id={labelId} hidden>
        {m.search_completion_chart_label({
          from: year(axis.from),
          to: year(axis.to),
          chosen: spanLabel(said),
          papers: papersText(papersIn(years, said)),
        })}
      </span>
      <div className="zt:flex zt:min-h-5 zt:items-baseline zt:gap-2 zt:text-xs zt:text-(--text-muted)">
        {read ? (
          <span className="zt:shrink-0">
            <span className="zt:font-semibold zt:text-foreground">
              {spanLabel(read)}
            </span>
            {" · "}
            <span className="zt:tabular-nums">
              {papersText(papersIn(years, read))}
            </span>
          </span>
        ) : (
          m.search_completion_chart_idle()
        )}
        {reached && chart.chosen === null && (
          <span className="zt:ms-auto zt:truncate">
            {m.search_completion_chart_keys()}
          </span>
        )}
      </div>
      <div
        data-year-chart=""
        className={cn(
          "zt:relative zt:touch-none zt:border-b zt:border-(--background-modifier-border-hover)",
          low ? "zt:h-8" : "zt:h-12",
        )}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const at = yearAt(event);
          setDrag({ anchor: at, at });
        }}
        onPointerMove={(event) => {
          const at = yearAt(event);
          setHover(at);
          if (drag) setDrag({ ...drag, at });
        }}
        onPointerLeave={() => setHover(null)}
        onPointerCancel={() => setDrag(null)}
        onPointerUp={() => {
          if (drag) choose(drag);
          setDrag(null);
          setHover(null);
        }}
      >
        {chosen && (
          <Band
            axis={axis}
            span={chosen}
            className="zt:inset-y-0 zt:min-w-1 zt:border-b-2 zt:border-(--interactive-accent) zt:bg-primary-soft"
          />
        )}
        {(hover !== null || (reached && chart.chosen === null)) && (
          <Band
            axis={axis}
            span={{ from: hover ?? cursor.at, to: hover ?? cursor.at }}
            className="zt:inset-y-0 zt:bg-(--background-modifier-hover)"
          />
        )}
        {yearBars(years, axis).map(({ span, height }) => (
          <Band
            key={span.from}
            axis={axis}
            span={span}
            height={height}
            className={cn(
              "zt:bottom-0 zt:h-(--zt-bar) zt:min-h-0.5 zt:border-r zt:border-(--menu-background)",
              chosen === null || meetsSpan(span, chosen)
                ? "zt:bg-(--interactive-accent)"
                : "zt:bg-(--text-faint)",
            )}
          />
        ))}
      </div>
      <div
        aria-hidden
        className="zt:relative zt:h-4 zt:text-2xs zt:text-(--text-muted) zt:tabular-nums"
      >
        {yearTicks(axis).map((tick) => (
          <span
            key={tick}
            className="zt:absolute zt:left-(--zt-at) zt:-translate-x-1/2"
            style={
              {
                "--zt-at": `clamp(1.2em, ${percent((tick - axis.from + 0.5) / length)}, 100% - 1.2em)`,
              } as CSSProperties
            }
          >
            {tick}
          </span>
        ))}
      </div>
    </div>
  );
}

const CHIP = lazyClasses(() =>
  cn(
    "zt:flex zt:h-6 zt:cursor-(--cursor) zt:items-center zt:gap-1.5 zt:rounded-full zt:border zt:border-(--background-modifier-border) zt:px-2 zt:text-xs zt:text-foreground zt:hover:bg-(--background-modifier-hover) zt:data-active:border-(--text-accent) zt:data-active:bg-primary-soft zt:[.is-phone_&]:h-(--touch-size-s)",
  ),
);

function YearCells({
  body: { years, chart, quick, typed, hint },
  reached,
  cell,
  choose,
}: CellProps & {
  body: Years;
  reached: boolean;
  choose: (cursor: YearCursor) => void;
}) {
  const [only] = years;
  return (
    <>
      {chart ? (
        <Chart
          years={years}
          chart={chart}
          low={typed.length > 0}
          reached={reached}
          cell={cell}
          choose={choose}
        />
      ) : (
        only && (
          <div className={LINE()}>
            {m.search_completion_year_only({ year: year(only.year) })}
          </div>
        )
      )}
      {quick.length > 0 && (
        <div
          role="presentation"
          className="zt:flex zt:flex-wrap zt:gap-1 zt:px-2 zt:pt-1 zt:pb-1.5"
        >
          {quick.map((each) => (
            <div key={each.id} role="option" {...cell(each)} className={CHIP()}>
              {quickLabel(each)}
              <span className="zt:text-(--text-muted) zt:tabular-nums">
                <span aria-hidden>{each.papers.toLocaleString()}</span>
                <span className="zt:sr-only">{papersText(each.papers)}</span>
              </span>
            </div>
          ))}
        </div>
      )}
      {typed.map((each) => {
        const note = typedNote(each);
        return (
          <div key={each.id} role="option" {...cell(each)} className={ROW()}>
            <span>{typedLabel(each)}</span>
            {note !== null && <span className={NOTE()}>{note}</span>}
            {each.form !== "open" && <Count papers={each.papers} />}
          </div>
        );
      })}
      {hint !== null && <div className={LINE()}>{YEAR_HINTS[hint]()}</div>}
    </>
  );
}

function nothingText({ key, typed, rest }: ValuePlace): string {
  if (typed.trim() !== "") return m.search_completion_nothing_typed({ key });
  return rest === null
    ? m.search_completion_nothing_library({ key })
    : m.search_completion_nothing_match({ key });
}

const UNREAD_PDFS_TEXT = { "no-text": needsPdfText, reading: readingPdfsText };

export const popupRole = (body: PopupBody) =>
  body._tag === "Collections" && body.tree ? "tree" : "listbox";

const HEIGHT = { phone: 256, other: 276 };
const FIELD_GAP = 4;

/** A pane cuts what leaves it, so on a phone and a tablet the popup stands in the free part of the window. */
function placeInWindow({
  popup,
  free,
  fieldRow,
  height,
}: {
  popup: HTMLElement;
  free: HTMLElement;
  fieldRow: HTMLElement;
  height: number;
}): void {
  const area = free.getBoundingClientRect();
  const row = fieldRow.getBoundingClientRect();
  const { side, edge, room } = sidePlace({
    anchor: { top: row.top - FIELD_GAP, bottom: row.bottom + FIELD_GAP },
    free: area,
    height,
  });
  popup.setCssProps({
    top: side === "below" ? `${edge - area.top}px` : "",
    bottom: side === "above" ? `${area.bottom - edge}px` : "",
    left: `${row.left - area.left}px`,
    width: `${row.width}px`,
    "max-height": `${Math.min(height, room)}px`,
  });
}

export function CompletionPopup({
  id,
  fieldRow,
  open: { popup, active, reached, waiting },
  press,
  toggle,
  chooseYears,
}: {
  id: string;
  fieldRow: RefObject<HTMLElement | null>;
  open: OpenPopup;
  press: (cell: Cell) => void;
  toggle: (cell: CollectionCell) => void;
  chooseYears: (cursor: YearCursor) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const free = useRef<HTMLDivElement>(null);
  const { place, body } = popup;
  const height = useIsPhone() ? HEIGHT.phone : HEIGHT.other;
  useLayoutEffect(() => {
    const popupEl = box.current;
    const freeEl = free.current;
    const rowEl = fieldRow.current;
    if (!popupEl || !freeEl || !rowEl) return;
    const { win } = rowEl;
    let frame = 0;
    // A sidebar that slides in moves the field with no scroll and no resize.
    const follow = () => {
      placeInWindow({ popup: popupEl, free: freeEl, fieldRow: rowEl, height });
      frame = win.requestAnimationFrame(follow);
    };
    follow();
    return () => win.cancelAnimationFrame(frame);
  }, [fieldRow, height]);
  useLayoutEffect(() => {
    box.current
      ?.querySelector("[data-active]")
      ?.scrollIntoView({ block: "nearest" });
  }, [active, body]);

  const cell: CellProps["cell"] = (each) => ({
    id: `${id}-${each.id}`,
    "data-active": each.id === active ? "" : undefined,
    "data-reached": reached && each.id === active ? "" : undefined,
    "aria-selected": each.id === active,
    onClick: () => press(each),
  });
  const heading =
    place._tag === "Key"
      ? m.search_completion_keys_heading()
      : place.rest === null
        ? m.search_completion_heading_library({ key: place.key })
        : m.search_completion_heading_match({ key: place.key });
  const headingId = `${id}-heading`;
  const line = (text: string, className?: string) => (
    <div role="status" className={cn(LINE(), className)}>
      {text}
    </div>
  );
  const content = (): ReactNode => {
    switch (body._tag) {
      case "Keys":
        return <KeyRows rows={body.rows} cell={cell} />;
      case "Reading":
        return line(m.search_completion_reading(), LATE());
      case "Failed":
        return line(m.search_completion_failed());
      case "Nothing":
        return place._tag === "Value" && line(nothingText(place));
      case "UnreadPdfs":
        return line(UNREAD_PDFS_TEXT[body.why]());
      case "Values":
        return <ValueRows rows={body.rows} cell={cell} />;
      case "Collections":
        return (
          <CollectionRows
            rows={body.rows}
            tree={body.tree}
            cell={cell}
            toggle={toggle}
          />
        );
      case "Colors":
        return <ColorCells cells={body.cells} cell={cell} />;
      case "Years":
        return (
          <YearCells
            body={body}
            reached={reached && active === CHART}
            cell={cell}
            choose={chooseYears}
          />
        );
    }
  };
  const inWindow = Platform.isMobile ? fieldRow.current?.doc.body : undefined;
  const shown = (
    <div
      ref={box}
      data-search-completion={body._tag}
      className={cn(
        surface({ variant: "menu" }),
        "zt:absolute zt:p-1",
        inWindow
          ? "zt:pointer-events-auto"
          : "zt:inset-x-0 zt:top-full zt:z-(--layer-popover) zt:mt-1",
        SCROLL(),
      )}
      style={{ "--zt-popup-height": `${height}px` } as CSSProperties}
      tabIndex={-1}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div
        id={headingId}
        aria-hidden
        hidden={body._tag === "Nothing" || body._tag === "UnreadPdfs"}
        className="zt:truncate zt:px-2 zt:pt-1 zt:pb-1 zt:text-xs zt:font-medium zt:text-(--text-muted)"
      >
        {heading}
      </div>
      <div
        id={id}
        role={popupRole(body)}
        aria-labelledby={headingId}
        aria-busy={waiting || body._tag === "Reading" || undefined}
        aria-multiselectable={body._tag === "Colors" || undefined}
        tabIndex={-1}
        className={waiting ? "zt:opacity-60" : undefined}
      >
        {content()}
        {"more" in body && body.more && (
          <div className={LINE()}>{m.search_completion_more()}</div>
        )}
      </div>
    </div>
  );
  return inWindow
    ? createPortal(
        <div
          ref={free}
          className="zt-root zt:pointer-events-none zt:fixed zt:inset-x-0 zt:top-[calc(var(--safe-area-inset-top,0px)+var(--size-4-2))] zt:bottom-[calc(var(--zotlit-window-covered-bottom,0px)+var(--size-4-2))] zt:z-(--layer-popover)"
        >
          {shown}
        </div>,
        inWindow,
      )
    : shown;
}
