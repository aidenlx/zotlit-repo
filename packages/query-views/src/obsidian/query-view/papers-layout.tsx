import type { ItemRowGestures } from "#core/query-view/item-rows.ts";
import type { OnDeviceFiles } from "#core/query-view/on-device.ts";
import type { QueryViewValue } from "#worker/item-query/query-view.ts";
import type { CSSProperties, ReactNode } from "react";
import { Fragment, useMemo, useRef, useSyncExternalStore } from "react";

import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import type { OpenTarget } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { resolveVenue } from "@zotlit/db";
import { CITING_PAPER_COUNT, creatorLineOf } from "@zotlit/item-query";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import {
  FirstLine,
  Icon,
} from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { itemTypeIcon, PDF_ICON } from "@zotlit/obsidian-kit/item-type-icon.ts";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";

import type { DrawnEntry, WindowEntry } from "./items-window.tsx";
import { ItemsWindow } from "./items-window.tsx";
import type { QueryLayout } from "./layouts.ts";
import { MatchList } from "./matches-cell.tsx";
import { useQueryTask } from "./model.ts";
import {
  HEADING_ESTIMATE,
  RecordGroupHeading,
  groupEntries,
  useRecordGroups,
} from "./record-rows.tsx";
import type { ChildState, TableRecord } from "./table-layout.tsx";
import {
  EXPANDER_ROW,
  Expander,
  LOADING_TEXT,
  ReaderLink,
  TABLE_FIELDS,
  childSource,
  id,
  useChildren,
} from "./table-layout.tsx";
import type { LiteratureNotes } from "./table-notes.ts";
import { isValueList } from "./value-text.ts";
import type { QueryView } from "./view.tsx";

import { creatorsText } from "#core/creators-text.ts";
import { useItemRow } from "#core/query-view/item-rows.ts";
import { useOnDevice } from "#core/query-view/on-device.ts";
import { ExpanderSpace } from "#obsidian/query-view/expander-space.tsx";

import "./papers-layout.css";

export const PAPERS_LAYOUT: QueryLayout = {
  type: "papers",
  datasets: ["items"],
  name: () => m.query_view_layout_papers(),
  icon: "library",
};

export const PAPERS_FIELDS: readonly string[] = [
  "itemType",
  "title",
  "creatorLine",
  "date.year",
  "publicationTitle",
  "publisher",
  "attachments[].fileType",
  ...TABLE_FIELDS,
];

const MARK_SLOT = lazyClasses(() =>
  cn("zt:flex zt:w-(--icon-xs) zt:shrink-0 zt:items-center zt:justify-center"),
);

const ATTACHMENT_KINDS = [
  {
    type: "pdf",
    icon: PDF_ICON,
    label: () => m.query_view_papers_attachment_pdf(),
  },
  {
    type: "epub",
    icon: "book-open",
    label: () => m.query_view_papers_attachment_epub(),
  },
  {
    type: "web",
    icon: "globe",
    label: () => m.query_view_papers_attachment_web(),
  },
] as const;

function text(value: QueryViewValue | undefined): string {
  return typeof value === "string" ? value : "";
}

function list(value: QueryViewValue | undefined): readonly QueryViewValue[] {
  return isValueList(value) ? value : [];
}

function yearText(value: QueryViewValue | undefined): string {
  return typeof value === "number" ? String(value) : "";
}

export function metaText(values: TableRecord["values"]): string {
  const venue = resolveVenue({
    publicationTitle: text(values.publicationTitle) || null,
    publisher: text(values.publisher) || null,
    volume: null,
    issue: null,
    pages: null,
  });
  return [
    creatorsText(creatorLineOf(values.creatorLine)),
    yearText(values["date.year"]),
    venue ?? "",
  ]
    .filter((part) => part !== "")
    .join(" · ");
}

function citingPapersOf(values: TableRecord["values"]): number | null {
  const count = values[CITING_PAPER_COUNT];
  return typeof count === "number" ? count : null;
}

function mainAttachmentKind(values: TableRecord["values"]) {
  const types = list(values["attachments[].fileType"]);
  return ATTACHMENT_KINDS.find((kind) => types.includes(kind.type)) ?? null;
}

export function holdsPdf(values: Readonly<Record<string, QueryViewValue>>) {
  return list(values["attachments[].fileType"]).includes("pdf");
}

function useNotePath(notes: LiteratureNotes, itemKey: string): string | null {
  return useSyncExternalStore(
    (listener) => notes.on("changed", listener),
    () => notes.find(itemKey)?.path ?? null,
  );
}

const ESTIMATES = { heading: HEADING_ESTIMATE, row: 46, line: 32 };

const GHOST = lazyClasses(() =>
  cn(
    "zt-query-papers-ghost zt:bg-repeat-y zt:[--zt-ghost:var(--background-modifier-hover)]",
    "zt:[--zt-ghost-meta:calc(var(--font-ui-smaller)*var(--line-height-tight))] zt:[--zt-ghost-pad:var(--size-2-3)] zt:[--zt-ghost-title:calc(var(--font-ui-small)*var(--line-height-tight))]",
    "zt:[--zt-ghost-icon:calc(var(--size-4-1)+var(--icon-xs)+3*var(--size-2-3))] zt:[--zt-ghost-text:calc(var(--zt-ghost-icon)+var(--icon-s)+var(--size-2-3))]",
  ),
);

export function PapersLayout({ view }: { view: QueryView }) {
  const { groups } = useRecordGroups(view);
  const { literatureNotes, readers } = view.tableDeps;
  const { children: expanded, toggle } = useChildren(view);
  const gestures = view.rows;
  const entries = useMemo(() => groupEntries(groups), [groups]);
  const windowEntries = useMemo(
    () =>
      entries.map((entry): WindowEntry => {
        if (entry.kind === "heading")
          return { key: entry.key, kind: "heading", item: null };
        const { row } = entry.record;
        return {
          key: entry.key,
          kind:
            metaText(row.values) !== "" ||
            citingPapersOf(row.values) !== null ||
            view.reason(row) !== null
              ? "row"
              : "line",
          item: row.indexedKey,
          own: expanded.has(id({ kind: "item", key: row.indexedKey })),
        };
      }),
    [entries, expanded, view],
  );
  const draw = (index: number): DrawnEntry => {
    const entry = entries[index]!;
    if (entry.kind === "heading")
      return {
        props: { className: cn(index > 0 && "zt:pt-2") },
        children: <RecordGroupHeading group={entry.group} />,
      };
    const { row } = entry.record;
    return {
      props: {
        className: cn("zt:border-b-(length:--border-width) zt:border-border"),
        "data-query-papers-row": row.indexedKey,
      },
      children: (
        <PaperRow
          item={{ kind: "item", key: row.indexedKey, values: row.values }}
          reason={view.reason(row)}
          notes={literatureNotes}
          readers={readers}
          expanded={expanded}
          toggle={toggle}
          gestures={gestures}
          onDevice={view.onDevice}
        />
      ),
    };
  };
  return (
    <ItemsWindow
      view={view}
      entries={windowEntries}
      estimates={ESTIMATES}
      box={{
        className: cn(
          "zt:px-1 zt:pb-11 zt:not-in-[.zt-query-note]:scroll-gutter zt:in-[.zt-query-note]:pb-2",
        ),
        "data-query-layout": "papers",
      }}
      flow={{
        kind: "list",
        as: "ul",
        props: { className: cn("zt:m-0 zt:list-none zt:p-0") },
        ghost: GHOST(),
      }}
      draw={draw}
    />
  );
}

interface Expansion {
  readonly expanded: ReadonlyMap<string, ChildState>;
  readonly toggle: (record: TableRecord) => void;
  readonly readers: TargetOpenGesture;
}

function DeviceMark({
  files,
  itemKey,
}: {
  files: OnDeviceFiles;
  itemKey: string;
}) {
  const mark = useOnDevice(files, itemKey);
  if (mark === null) return null;
  return (
    <span
      className="zt:flex zt:items-center zt:gap-0.5"
      data-query-papers-device={mark.kind}
    >
      <span className="zt:sr-only">{mark.label}</span>
      <Icon
        name={mark.icon}
        size="xs"
        className={cn(mark.kind === "opening" && "zt:animate-pulse")}
      />
      {mark.progress !== null && (
        <span
          aria-hidden="true"
          className="zt:text-xs zt:whitespace-nowrap zt:text-muted-foreground zt:tabular-nums"
        >
          {mark.progress}
        </span>
      )}
    </span>
  );
}

export function DeviceSlot({
  files,
  itemKey,
}: {
  files: OnDeviceFiles | undefined;
  itemKey: string;
}) {
  if (files === undefined) return null;
  return (
    <span
      className={cn(MARK_SLOT(), "zt:w-auto zt:min-w-(--icon-xs)")}
      data-query-papers-slot="device"
    >
      <DeviceMark files={files} itemKey={itemKey} />
    </span>
  );
}

function PdfMark({
  onTap,
}: {
  onTap: (inside: boolean, event: globalThis.MouseEvent) => void;
}) {
  const pressedOutside = useRef(false);
  return (
    <IconButton
      icon={PDF_ICON}
      size="xs"
      className="zt:min-h-(--touch-size-m) zt:min-w-(--touch-size-m)"
      aria-label={m.library_view_menu_open_pdf()}
      data-query-papers-attachment="pdf"
      data-query-papers-open-pdf=""
      onPointerDown={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        pressedOutside.current =
          event.clientX < box.left ||
          event.clientX > box.right ||
          event.clientY < box.top ||
          event.clientY > box.bottom;
      }}
      onPointerCancel={() => {
        pressedOutside.current = false;
      }}
      onClick={(event) => {
        event.stopPropagation();
        const byPointer = event.detail > 0;
        const outside = byPointer && pressedOutside.current;
        pressedOutside.current = false;
        onTap(!outside, event.nativeEvent);
      }}
    />
  );
}

function PaperRow({
  item,
  notes,
  readers,
  expanded,
  toggle,
  reason,
  gestures,
  onDevice,
}: Expansion & {
  item: TableRecord;
  notes: LiteratureNotes;
  reason: string | null;
  gestures: ItemRowGestures | undefined;
  onDevice: OnDeviceFiles | undefined;
}) {
  const row = useItemRow(gestures, item.key);
  const open = expanded.has(id(item));
  const { values } = item;
  const note = useNotePath(notes, item.key);
  const titleId = useUniqueId();
  const meta = [metaText(values), reason ?? ""]
    .filter((part) => part !== "")
    .join(" · ");
  const citedBy = citingPapersOf(values);
  const kind = mainAttachmentKind(values);
  const pdfMark = kind?.type === "pdf" ? gestures?.pdfMark : undefined;
  const typeIcon = itemTypeIcon(text(values.itemType) || null);
  return (
    <>
      <div
        {...row}
        {...(gestures && { role: "group", "aria-labelledby": titleId })}
        className={cn(
          EXPANDER_ROW(),
          "zt:flex zt:items-start zt:gap-1.5 zt:rounded-sm zt:px-1 zt:py-1.5 zt:outline-hidden zt:hover:bg-(--background-modifier-hover) zt:focus-visible:shadow-focus-inset zt:data-revealed:animate-row-flash zt:data-selected:bg-(--nav-item-background-selected)",
        )}
      >
        <FirstLine className="zt:text-sm">
          <Expander
            record={item}
            open={open}
            onToggle={() => toggle(item)}
            holdsMore={note !== null}
          />
        </FirstLine>
        <FirstLine className="zt:text-sm">
          <Icon
            name={typeIcon}
            size="s"
            className="zt:shrink-0 zt:text-(--icon-color)"
            data-query-papers-icon={typeIcon}
          />
        </FirstLine>
        <div className="zt:min-w-0 zt:flex-1">
          <div
            id={titleId}
            className="zt:min-h-lh zt:truncate zt:text-sm zt:font-(--font-medium) zt:text-foreground"
            data-query-papers-title=""
          >
            {text(values.title)}
          </div>
          {(meta !== "" || citedBy !== null) && (
            <div className="zt:flex zt:gap-2 zt:text-xs zt:text-muted-foreground">
              <div
                className="zt:min-w-0 zt:flex-1 zt:truncate"
                data-query-papers-meta=""
              >
                {meta}
              </div>
              {citedBy !== null && (
                <div
                  className="zt:shrink-0 zt:tabular-nums"
                  data-query-papers-cited-by=""
                  {...tooltipAttrs(m.search_view_cited_by({ count: citedBy }))}
                >
                  {m.query_view_paper_cited_by({ count: citedBy })}
                </div>
              )}
            </div>
          )}
          <MatchList value={values.matches} className="zt:mt-0.5 zt:text-xs" />
        </div>
        <FirstLine
          className={cn(
            "zt:ms-(--size-2-1) zt:gap-1 zt:text-sm zt:text-(--icon-color)",
            pdfMark && "zt:-my-1.5 zt:h-auto zt:self-stretch",
          )}
        >
          <span className={MARK_SLOT()} data-query-papers-slot="note">
            {note !== null && (
              <span className="zt:flex" data-query-papers-note="">
                <span className="zt:sr-only">
                  {m.query_view_papers_note_marker()}
                </span>
                <Icon name="notebook-pen" size="xs" />
              </span>
            )}
          </span>
          <span
            className={cn(MARK_SLOT(), pdfMark && "zt:w-auto")}
            data-query-papers-slot="attachment"
          >
            {pdfMark ? (
              <PdfMark
                onTap={(inside, event) =>
                  inside
                    ? pdfMark(item.key, event)
                    : gestures?.click(item.key, event)
                }
              />
            ) : (
              kind && (
                <span
                  className="zt:flex"
                  data-query-papers-attachment={kind.type}
                >
                  <span className="zt:sr-only">{kind.label()}</span>
                  <Icon name={kind.icon} size="xs" />
                </span>
              )
            )}
          </span>
          <DeviceSlot files={onDevice} itemKey={item.key} />
        </FirstLine>
      </div>
      {open && (
        <ul className="zt:m-0 zt:list-none zt:p-0 zt:pb-1">
          <ChildRows
            parent={item}
            depth={1}
            expanded={expanded}
            toggle={toggle}
            readers={readers}
          />
          {note !== null && <LiteratureNoteRow notes={notes} item={item} />}
        </ul>
      )}
    </>
  );
}

const CHILD_ROW = lazyClasses(() =>
  cn(
    EXPANDER_ROW(),
    "zt:flex zt:min-w-0 zt:items-center zt:gap-1.5 zt:rounded-sm zt:py-0.5 zt:ps-(--zt-indent) zt:pe-1 zt:text-xs zt:hover:bg-(--background-modifier-hover)",
  ),
);

function ChildRows({
  parent,
  depth,
  expanded,
  toggle,
  readers,
}: Expansion & { parent: TableRecord; depth: number }) {
  const state = expanded.get(id(parent));
  if (!state) return null;
  if (state.phase === "loading")
    return state.pending.map((child, at) => (
      <li
        key={id(child)}
        className={cn(CHILD_ROW(), "zt:text-muted-foreground")}
        style={
          { "--zt-indent": `calc(${depth} * var(--size-4-5))` } as CSSProperties
        }
        data-query-table-status="loading"
      >
        <ExpanderSpace />
        <Icon
          name={childSource(child.kind).icon}
          size="xs"
          className="zt:shrink-0 zt:text-(--icon-color)"
        />
        {at === 0 && (
          <span className={LOADING_TEXT()} data-query-loading="">
            {m.query_view_table_loading()}
          </span>
        )}
      </li>
    ));
  if (state.phase === "failed")
    return (
      <li
        className={cn(CHILD_ROW(), "zt:text-muted-foreground")}
        style={
          { "--zt-indent": `calc(${depth} * var(--size-4-5))` } as CSSProperties
        }
        data-query-table-status={state.phase}
      >
        {m.query_view_table_children_failed()}
      </li>
    );
  const link = (target: OpenTarget, children: ReactNode) => (
    <ReaderLink readers={readers} target={target}>
      {children}
    </ReaderLink>
  );
  return state.rows.map((record) => {
    const source = childSource(record.kind);
    return (
      <Fragment key={id(record)}>
        <li
          className={CHILD_ROW()}
          style={
            {
              "--zt-indent": `calc(${depth} * var(--size-4-5))`,
            } as CSSProperties
          }
          data-query-papers-child={record.kind}
          data-query-key={record.key}
        >
          <Expander
            record={record}
            open={expanded.has(id(record))}
            onToggle={() => toggle(record)}
          />
          <Icon
            name={source.icon}
            size="xs"
            className="zt:shrink-0 zt:text-(--icon-color)"
          />
          {source.render(record, { parent, link })}
        </li>
        <ChildRows
          parent={record}
          depth={depth + 1}
          expanded={expanded}
          toggle={toggle}
          readers={readers}
        />
      </Fragment>
    );
  });
}

function LiteratureNoteRow({
  notes,
  item,
}: {
  notes: LiteratureNotes;
  item: TableRecord;
}) {
  const run = useQueryTask();
  const note = notes.find(item.key);
  if (!note) return null;
  return (
    <li
      className={CHILD_ROW()}
      style={{ "--zt-indent": "calc(1 * var(--size-4-5))" } as CSSProperties}
      data-query-papers-child="literature-note"
    >
      <ExpanderSpace />
      <Icon
        name="notebook-pen"
        size="xs"
        className="zt:shrink-0 zt:text-(--icon-color)"
      />
      <a
        className="internal-link zt:truncate"
        href={note.path}
        data-query-note={note.path}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          run(notes.open(note, event.nativeEvent));
        }}
      >
        {note.basename}
      </a>
    </li>
  );
}
