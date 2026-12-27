import type { SearchViewState, Shown } from "#core/search-view/model.ts";
import type { HitKind } from "#core/search-view/tables.ts";
import { useAtomValue } from "@effect/atom-react";
import { Menu } from "obsidian";
import { useEffect, useMemo, useRef, useState } from "react";

import { PAGE_KIND } from "@zotlit/item-query";
import { CLOUD_PAGES_OF_SEARCH } from "@zotlit/item-query/cloud-pages";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import {
  focusBackOnHide,
  showMenuAtButton,
} from "@zotlit/obsidian-kit/menu.ts";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { searchStateAtom } from "@zotlit/plugin-services/obsidian/item-lookup/atoms.ts";
import { ONLINE_STATUS_ROW } from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";
import { useUniqueId } from "@zotlit/ui";
import { zoteroStateAtom } from "@zotlit/zotero-reads/client/atoms.ts";

import { failureLine } from "./failure-line.ts";
import { indexLineRow } from "./index-settings.ts";
import type { SearchedPdfs } from "./pdf-note.ts";
import {
  pdfFooter,
  pdfFooterText,
  searchesCloud,
  searchesPdfs,
} from "./pdf-note.ts";
import { Help, NothingFound, Papers, PdfAction } from "./results.tsx";
import type { SearchSurface } from "./surface.ts";

import { shownOf } from "#core/search-view/model.ts";
import {
  countedShown,
  countText,
  emptyAnswerText,
  faultOf,
  fieldLine,
  indexLineText,
  kindCounts,
  listShown,
  rowsCanComeFromPdfs,
  liveStatus,
  liveText,
  offersAllKinds,
  readingOf,
  showsKinds,
} from "#core/search-view/presentation.ts";
import { hitKind, SEARCH_SORTS } from "#core/search-view/tables.ts";
import { FOCUS, PLAIN } from "#obsidian/citing-papers/row.tsx";
import { PHONE_TAP } from "#obsidian/phone-tap.ts";
import { SearchInput } from "#obsidian/search-input/search-input.tsx";
import { LineAction, SettingLink } from "#obsidian/setting-link.tsx";

/** The live region speaks the count of an answer once the text has been still this long. */
const LIVE_PAUSE_MS = 1000;

function SettingsButton({ surface }: { surface: SearchSurface }) {
  const { sort } = useAtomValue(surface.asked);
  return (
    <IconButton
      icon="sliders-horizontal"
      aria-label={m.search_view_settings()}
      aria-haspopup="menu"
      className={cn(
        "zt:relative zt:min-h-(--input-height) zt:shrink-0",
        PHONE_TAP(),
      )}
      data-search-settings=""
      onClick={(event) => {
        const menu = new Menu().setNoIcon();
        menu.addItem((item) =>
          item.setTitle(m.search_view_sort_heading()).setIsLabel(true),
        );
        for (const entry of SEARCH_SORTS)
          menu.addItem((item) =>
            item
              .setTitle(entry.label())
              .setChecked(entry.sort === sort)
              .onClick(() => surface.change({ sort: entry.sort })),
          );
        focusBackOnHide(menu, event.currentTarget);
        showMenuAtButton(menu, event.currentTarget, "end");
      }}
    />
  );
}

function useFirstDownload() {
  const library = useAtomValue(searchStateAtom);
  return library._tag === "AwaitingCopy" ? library : null;
}

function StateLine({
  surface,
  state,
}: {
  surface: SearchSurface;
  state: SearchViewState;
}) {
  const library = useAtomValue(zoteroStateAtom);
  const line = fieldLine(state, useFirstDownload());
  if (line === null) return null;
  if (line._tag === "Downloading") {
    const { text, syncing } = line.download;
    return (
      <LineOf
        surface={surface}
        text={text}
        row={syncing ? null : ONLINE_STATUS_ROW}
        data={{ "data-search-downloading": "" }}
      />
    );
  }
  if (line._tag === "Failed") {
    const { text, row, retry } = failureLine(line.code, library);
    return (
      <LineOf
        surface={surface}
        text={text}
        row={row}
        data={{ "data-search-failed": line.code }}
        retry={retry}
      />
    );
  }
  return (
    <LineOf
      surface={surface}
      text={indexLineText(line.line)}
      row={indexLineRow(line.line)}
      data={{ "data-search-index": line.line._tag }}
    />
  );
}

function LineOf({
  surface,
  text,
  row,
  data,
  retry = false,
}: {
  surface: SearchSurface;
  text: string;
  row: string | null;
  data: Readonly<Record<`data-${string}`, string>>;
  retry?: boolean;
}) {
  return (
    <p
      className="zt:m-0 zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)"
      {...data}
    >
      {text}
      {retry && (
        <LineAction
          data-search-retry=""
          onClick={() => {
            surface.focusSearch();
            surface.runner.again();
          }}
        >
          {m.search_view_try_again()}
        </LineAction>
      )}
      {row !== null && (
        <SettingLink row={row} openSetting={surface.openSetting} />
      )}
    </p>
  );
}

/* oxlint-disable zotlit-css/native-control-layout -- a kind chip takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const CHIP = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    "zt:inline-flex zt:h-6 zt:shrink-0 zt:cursor-(--cursor) zt:items-center zt:gap-1 zt:rounded-full zt:border zt:border-(--background-modifier-border) zt:px-2 zt:text-(length:--font-ui-smaller) zt:text-(--text-normal) zt:hover:bg-(--background-modifier-hover)",
    "zt:aria-pressed:border-(--text-accent) zt:aria-pressed:bg-primary-soft zt:aria-pressed:ps-1.25",
    "zt:relative zt:[.is-phone_&]:h-8",
    PHONE_TAP(),
  ),
);
/* oxlint-enable zotlit-css/native-control-layout */

const KINDS = lazyClasses(() =>
  cn(
    "zt:col-start-1 zt:row-start-1 zt:flex zt:flex-wrap zt:content-start zt:gap-(--size-4-1) zt:[.is-phone_&]:gap-y-(--size-4-3)",
  ),
);

/** On this device the engine counts each PDF page that matches: tens of thousands for a common word in a library of thousands of PDFs. */
const widestCount = (pdfs: SearchedPdfs | null) =>
  searchesCloud(pdfs)
    ? countText(CLOUD_PAGES_OF_SEARCH, true)
    : countText(88_888, false);

function ChipContent({
  kind,
  pressed,
  count,
}: {
  kind: HitKind;
  pressed: boolean;
  count: string | null;
}) {
  return (
    <>
      {pressed && <Icon name="check" size={10} strokeWidth={3.5} />}
      <span>{hitKind(kind).chip()}</span>
      {count !== null && (
        <span className="zt:text-(--text-muted) zt:tabular-nums">{count}</span>
      )}
    </>
  );
}

function KindRow({
  surface,
  shown,
}: {
  surface: SearchSurface;
  shown: Shown | null;
}) {
  const { kinds } = useAtomValue(surface.asked);
  const labelId = useUniqueId();
  const pdfs = useAtomValue(surface.pdfs);
  const readsPdfs = searchesPdfs(pdfs);
  const chips = kindCounts(shown, readsPdfs).map(
    ({ kind, count, atLeast }) => ({
      kind,
      pressed: kinds.includes(kind),
      count: count === null ? null : countText(count, atLeast),
    }),
  );
  return (
    <div className="zt:grid">
      {/* Keeps the height of the row with the widest count of the PDF pages, which comes after the first rows, so that the list does not move. */}
      <div aria-hidden className={cn(KINDS(), "zt:invisible")}>
        {chips.map(({ kind, pressed, count }) => (
          <span key={kind} className={CHIP()}>
            <ChipContent
              kind={kind}
              pressed={pressed}
              count={kind === PAGE_KIND ? widestCount(pdfs) : count}
            />
          </span>
        ))}
      </div>
      <div
        role="group"
        aria-labelledby={labelId}
        className={KINDS()}
        data-search-kinds=""
      >
        <span id={labelId} hidden>
          {m.search_view_kinds_label()}
        </span>
        {chips.map((chip) => (
          <button
            key={chip.kind}
            type="button"
            className={CHIP()}
            aria-pressed={chip.pressed}
            data-search-kind={chip.kind}
            onClick={() =>
              surface.change({
                kinds: chip.pressed
                  ? kinds.filter((each) => each !== chip.kind)
                  : [...kinds, chip.kind],
              })
            }
          >
            <ChipContent {...chip} />
          </button>
        ))}
      </div>
    </div>
  );
}

function LiveRegion({
  state,
  unfinished,
}: {
  state: SearchViewState;
  unfinished: boolean;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [spoken, setSpoken] = useState("");
  const downloading = useFirstDownload() !== null;
  const status = liveStatus(state, unfinished, downloading);
  const text = status && liveText(status);
  useEffect(() => {
    const win = el.current?.win;
    if (text === null || !win) return;
    const timer = win.setTimeout(() => setSpoken(text), LIVE_PAUSE_MS);
    return () => win.clearTimeout(timer);
  }, [text]);
  return (
    <div ref={el} role="status" className="zt:sr-only" data-search-live="">
      {spoken}
    </div>
  );
}

function List({
  surface,
  state,
  unfinished,
}: {
  surface: SearchSurface;
  state: SearchViewState;
  unfinished: boolean;
}) {
  const extending = useAtomValue(surface.runner.extending);
  const list = listShown(state, unfinished);
  switch (list._tag) {
    case "Help":
      return <Help surface={surface} />;
    case "Blank":
      return null;
    case "NothingFound":
    case "Cut":
      return (
        <NothingFound
          surface={surface}
          text={emptyAnswerText(list)}
          cut={list._tag === "Cut"}
          stale={list.stale}
          allKinds={offersAllKinds(list.shown)}
        />
      );
    case "Rows":
      return (
        <Papers
          surface={surface}
          shown={list.shown}
          busy={list.busy}
          stale={list.stale}
          extending={extending}
        />
      );
  }
}

/** Enter in the field goes to the first paper, once the answer to the text is there. */
function useEnterToResults(state: SearchViewState, typed: string) {
  const root = useRef<HTMLDivElement>(null);
  const entered = useRef<string | null>(null);
  const answered = shownOf(state)?.ask.typed === typed;
  const go = () => {
    if (entered.current === null) return;
    const field = root.current?.querySelector("[data-search-field]");
    const left =
      entered.current !== typed || field?.doc.activeElement !== field;
    if (!left && !answered) return;
    entered.current = null;
    if (!left)
      root.current?.querySelector<HTMLElement>("[data-search-title]")?.focus();
  };
  useEffect(go);
  return {
    root,
    goToResults: () => {
      entered.current = typed;
      go();
    },
  };
}

export function SearchViewBody({ surface }: { surface: SearchSurface }) {
  const state = useAtomValue(surface.runner.state);
  const { typed } = useAtomValue(surface.asked);
  const downloading = useFirstDownload() !== null;
  const { root, goToResults } = useEnterToResults(state, typed);
  const reading = useMemo(() => readingOf(state), [state]);
  const fault = useMemo(() => faultOf(state), [state]);
  const [unfinished, setUnfinished] = useState(false);
  return (
    <div
      ref={root}
      className={cn(
        "zt:flex zt:h-full zt:min-h-0 zt:flex-col zt:text-(length:--font-ui-small) zt:[--background-modifier-border-focus:var(--text-accent)]",
        "zt:[--zt-sv-bar:3px] zt:[--zt-sv-column:64ch] zt:[--zt-sv-row:var(--size-4-2)] zt:[--zt-sv-step:var(--size-4-3)]",
        "zt:[--zt-sv-edge:max(var(--size-4-3),calc((100%-var(--zt-sv-column))/2))] zt:[.mod-root_&]:[--zt-sv-edge:max(var(--size-4-4),calc((100%-var(--zt-sv-column))/2))] zt:[.is-phone_&]:[--zt-sv-edge:var(--size-4-4)]",
      )}
      data-search-view=""
    >
      <div className="zt:flex zt:shrink-0 zt:flex-col zt:gap-(--size-4-2) zt:px-(--zt-sv-edge) zt:pt-(--size-4-2) zt:pb-(--size-4-2)">
        <SearchInput
          value={typed}
          onChange={(next, caret) => surface.change({ typed: next, caret })}
          reading={reading}
          fault={fault}
          label={m.search_view_field_label()}
          placeholder={m.search_view_field_label()}
          lineBelow={downloading}
          trailing={<SettingsButton surface={surface} />}
          completion={surface.completion}
          onUnfinishedValue={setUnfinished}
          onSubmit={goToResults}
        />
        <StateLine surface={surface} state={state} />
        {showsKinds(state) && (
          <KindRow surface={surface} shown={countedShown(state)} />
        )}
      </div>
      <div
        data-search-scroll=""
        className="zt:min-h-0 zt:flex-1 zt:overflow-y-auto zt:px-[calc(var(--zt-sv-edge)-var(--zt-sv-row))] zt:pt-(--size-4-1) zt:pb-(--size-4-8) zt:scroll-pb-(--size-4-8)"
      >
        <List surface={surface} state={state} unfinished={unfinished} />
      </div>
      <PdfFooter surface={surface} listsMatches={rowsCanComeFromPdfs(state)} />
      <LiveRegion state={state} unfinished={unfinished} />
    </div>
  );
}

/** Stands below the list, so that no row moves when the reading starts or ends. */
function PdfFooter({
  surface,
  listsMatches,
}: {
  surface: SearchSurface;
  listsMatches: boolean;
}) {
  const pdfs = useAtomValue(surface.pdfs);
  const footer = pdfFooter(pdfs, listsMatches);
  return (
    footer && (
      <p
        className="zt:m-0 zt:shrink-0 zt:border-t zt:border-(--background-modifier-border) zt:px-(--zt-sv-edge) zt:py-(--size-4-2) zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)"
        data-search-footer={footer._tag}
      >
        {pdfFooterText(footer)}
        <PdfAction surface={surface} pdfs={pdfs?._tag} />
      </p>
    )
  );
}
