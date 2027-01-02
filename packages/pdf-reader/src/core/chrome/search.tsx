/** @jsxImportSource preact */
import type { HitGroup } from "#/core/find/chapters.ts";
import type { SearchResults } from "#/core/find/find.ts";
import type { ListRow, OfferedGroup } from "#/core/find/list.ts";
import type { Piece } from "#/core/find/page-text.ts";
import type { MenuItem } from "#/core/host.ts";
import type { FindState } from "#/core/types.ts";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { Icon } from "./controls.tsx";
import { IconButton } from "./native/icon-button.tsx";
import { SearchField } from "./native/search-field.tsx";

import { pageText, useChrome } from "#/core/chrome/model.ts";
import { rowsOf } from "#/core/find/list.ts";
import { piecesOf } from "#/core/find/page-text.ts";
import { isOffered } from "#/core/shell/machine.ts";
import { clientFrame } from "#/core/viewer/client-frame.ts";

function useFocusReturn<T extends HTMLElement>(): RefObject<T | null> {
  const { actions } = useChrome();
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    return () => {
      if (element.contains(element.ownerDocument.activeElement))
        actions.focusPaper();
    };
  }, [actions]);
  return ref;
}

export function SearchButton(): JSX.Element {
  const { host, actions, shell } = useChrome();
  const state = useAtomValue(shell);
  const isOpen = state.panel === "search";
  return (
    <IconButton
      icon="lucide-search"
      part="search"
      label={host.t("pdf_reader_search")}
      expanded={isOpen}
      disabled={!isOffered(state)}
      onClick={() =>
        isOpen ? actions.send({ type: "close-panel" }) : actions.openSearch()
      }
    />
  );
}

function Field(): JSX.Element {
  const { host, actions, state, searchFocusAsked } = useChrome();
  const { query } = useAtomValue(state).find;
  const takesFocus = useAtomValue(searchFocusAsked);
  const setTakesFocus = useAtomSet(searchFocusAsked);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!takesFocus) return;
    setTakesFocus(false);
    const field = input.current!;
    // A focus puts a field that is out of view in the middle of the note.
    (field.closest('[role="search"]') ?? field).scrollIntoView({
      block: "nearest",
    });
    field.focus();
    field.select();
  }, [takesFocus, setTakesFocus]);
  const unfold = () => actions.send({ type: "touch-search-field" });
  return (
    <SearchField
      value={query}
      label={host.t("pdf_reader_search")}
      clearLabel={host.t("pdf_reader_clear_search")}
      part="search-field"
      inputRef={input}
      onPress={unfold}
      onChange={(text) => {
        actions.set({ find: { query: text } });
        unfold();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          actions.stepHit(event.shiftKey ? -1 : 1);
          if (host.platform.touchScreen) actions.focusPaper();
        } else if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          actions.send({ type: "escape" });
        }
      }}
    />
  );
}

function Options(): JSX.Element {
  const { host, actions, registry, state, searchDisplay } = useChrome();
  const items = (): readonly MenuItem[] => {
    const { find } = registry.get(state);
    const display = registry.get(searchDisplay);
    return [
      ...(
        [
          ["caseSensitive", "pdf_reader_search_match_case"],
          ["entireWord", "pdf_reader_search_whole_words"],
          ["matchDiacritics", "pdf_reader_search_match_diacritics"],
          ["highlightAll", "pdf_reader_search_highlight_all"],
        ] as const
      ).map(([id, title]) => ({
        id,
        title: host.t(title),
        section: "action" as const,
        checked: find[id],
        run: () => {
          actions.set({ find: { [id]: !find[id] } });
          actions.send({ type: "touch-search-field" });
        },
      })),
      ...(
        [
          ["allFolded", "pdf_reader_search_all_folded"],
          ["sentence", "pdf_reader_search_whole_sentences"],
        ] as const
      ).map(([id, title]) => ({
        id,
        title: host.t(title),
        section: "view" as const,
        checked: display[id],
        run: () => actions.setSearchDisplay({ ...display, [id]: !display[id] }),
      })),
    ];
  };
  return (
    <IconButton
      icon="lucide-more-horizontal"
      part="search-options"
      label={host.t("pdf_reader_search_options")}
      popup="menu"
      onClick={(button) => host.menu(button, items())}
    />
  );
}

function Close(): JSX.Element {
  const { host, actions } = useChrome();
  return (
    <IconButton
      icon="lucide-x"
      part="search-close"
      label={host.t("pdf_reader_search_close")}
      onClick={() => actions.send({ type: "close-panel" })}
    />
  );
}

function Count(props: { readonly find: FindState }): JSX.Element {
  const { host } = useChrome();
  const { phase, result } = props.find;
  const text = () => {
    if (phase === "not-found") return host.t("pdf_reader_search_none");
    if (phase !== "found" || !result) return "";
    const { current, capped } = result;
    const shown = (count: number) =>
      capped ? count.toLocaleString("en") : count;
    const total = shown(result.total);
    if (current === 0)
      return host.t(
        capped ? "pdf_reader_search_total_capped" : "pdf_reader_search_total",
        { total },
      );
    return host.t(
      capped ? "pdf_reader_search_count_capped" : "pdf_reader_search_count",
      { current: shown(current), total },
    );
  };
  return (
    <span
      role="status"
      data-zpr-part="search-count"
      className="zpr:max-w-24 zpr:shrink-0 zpr:text-end zpr:text-xs zpr:tabular-nums zpr:text-muted"
    >
      {text()}
    </span>
  );
}

function Steps(props: { readonly find: FindState }): JSX.Element {
  const { host, actions } = useChrome();
  const disabled = !props.find.result;
  return (
    <>
      <IconButton
        icon="lucide-arrow-up"
        part="search-previous"
        label={host.t("pdf_reader_search_previous")}
        disabled={disabled}
        onClick={() => actions.stepHit(-1)}
      />
      <IconButton
        icon="lucide-arrow-down"
        part="search-next"
        label={host.t("pdf_reader_search_next")}
        disabled={disabled}
        onClick={() => actions.stepHit(1)}
      />
    </>
  );
}

export function SearchRow(): JSX.Element {
  const { shell, state } = useChrome();
  const { folded } = useAtomValue(shell);
  const { find } = useAtomValue(state);
  return (
    <div
      ref={useFocusReturn<HTMLDivElement>()}
      data-zpr-part="search-row"
      className="zpr:flex zpr:min-w-0 zpr:flex-1 zpr:items-center zpr:gap-1 zpr:ps-1"
    >
      <Field />
      <Count find={find} />
      {folded ? <Steps find={find} /> : <Options />}
      <Close />
    </div>
  );
}

const ROW =
  "zpr:flex zpr:w-full zpr:items-baseline zpr:gap-2 zpr:rounded-sm zpr:px-2 zpr:py-1.5 zpr:text-start zpr:text-sm zpr:text-foreground zpr:hover:bg-hover zpr:finger:min-h-11 zpr:aria-current:bg-active";

function GroupRow(props: {
  readonly row: Extract<ListRow, { readonly kind: "group" }>;
}): JSX.Element {
  const { host, choices } = useChrome();
  const { group, id, count, isOpen } = props.row;
  const setChoices = useAtomSet(choices);
  const page = usePageText();
  const nameOf = (shown: HitGroup | OfferedGroup) => {
    if ("name" in shown) return shown.name;
    if (shown.kind === "chapter") return shown.title;
    return shown.kind === "start"
      ? host.t("pdf_reader_search_start")
      : host.t("pdf_reader_page", { page: page(shown.pageIndex) });
  };
  return (
    <button
      type="button"
      data-zpr-control
      data-zpr-part="search-group"
      aria-expanded={isOpen}
      onClick={() =>
        setChoices((choices) => ({
          ...choices,
          open: new Map(choices.open).set(id, !isOpen),
        }))
      }
      className="zpr:sticky zpr:top-0 zpr:z-1 zpr:flex zpr:w-full zpr:items-center zpr:gap-1 zpr:bg-pop zpr:px-1 zpr:py-1.5 zpr:text-start zpr:text-sm zpr:font-semibold zpr:text-foreground zpr:finger:min-h-11"
    >
      <Icon name={isOpen ? "lucide-chevron-down" : "lucide-chevron-right"} />
      <span className="zpr:min-w-0 zpr:flex-1 zpr:truncate">
        {nameOf(group)}
      </span>
      <span className="zpr:pe-1 zpr:text-xs zpr:font-normal zpr:tabular-nums zpr:text-muted">
        {count}
      </span>
    </button>
  );
}

function usePageText(): (pageIndex: number) => string {
  const { state, labels } = useChrome();
  const { showPageLabels } = useAtomValue(state);
  const pageLabels = useAtomValue(labels);
  return (pageIndex) => pageText(pageLabels, showPageLabels, pageIndex);
}

function Words(props: { readonly pieces: readonly Piece[] }): JSX.Element {
  return (
    <>
      {props.pieces.map(({ text, isHit }, index) =>
        isHit ? <strong key={index}>{text}</strong> : text,
      )}
    </>
  );
}

function PageOf(props: { readonly pageIndex: number }): JSX.Element {
  const { host } = useChrome();
  const page = usePageText();
  return (
    <span className="zpr:shrink-0 zpr:text-xs zpr:tabular-nums zpr:text-muted">
      {host.t("pdf_reader_link_page", { page: page(props.pageIndex) })}
    </span>
  );
}

function MoreRow(props: {
  readonly row: Extract<ListRow, { readonly kind: "earlier" | "more" }>;
}): JSX.Element {
  const { host, choices } = useChrome();
  const setChoices = useAtomSet(choices);
  const { kind, groupId, shown, count } = props.row;
  return (
    <button
      ref={useFocusReturn<HTMLButtonElement>()}
      type="button"
      data-zpr-control
      data-zpr-part={`search-${kind}`}
      onClick={() =>
        setChoices((current) => ({
          ...current,
          shown: new Map(current.shown).set(groupId, shown),
        }))
      }
      className={`${ROW} zpr:text-muted`}
    >
      {host.t(
        kind === "more"
          ? "pdf_reader_search_more"
          : "pdf_reader_search_earlier",
        { count },
      )}
    </button>
  );
}

function Row(props: {
  readonly row: ListRow;
  readonly at: number | null;
}): JSX.Element {
  const { actions, searchDisplay } = useChrome();
  const { sentence } = useAtomValue(searchDisplay);
  const { row, at } = props;
  switch (row.kind) {
    case "group":
      return <GroupRow row={row} />;
    case "earlier":
    case "more":
      return <MoreRow row={row} />;
    case "hit": {
      const { pageIndex, pieces } = actions.excerpt(row.index);
      return (
        <button
          type="button"
          data-zpr-control
          data-zpr-part="search-hit"
          aria-current={at === row.index ? "true" : undefined}
          onClick={(event) => {
            actions.chooseHit(row.index, event.detail === 0);
            actions.focusPaper();
          }}
          className={ROW}
        >
          <span
            data-sentence={sentence ? "" : undefined}
            className="zpr:min-w-0 zpr:flex-1 zpr:not-data-sentence:line-clamp-2"
          >
            <Words pieces={pieces} />
          </span>
          <PageOf pageIndex={pageIndex} />
        </button>
      );
    }
    case "offered":
      return (
        <button
          type="button"
          data-zpr-control
          data-zpr-part="search-offered"
          onClick={(event) => {
            actions.goToRow(row.row.target, event.detail === 0);
            actions.focusPaper();
          }}
          className={ROW}
        >
          {row.row.color && (
            <span
              role="img"
              aria-label={row.row.color.name}
              style={{ "--zpr-swatch": row.row.color.value }}
              className="zpr:size-2.5 zpr:shrink-0 zpr:rounded-sm zpr:bg-(--zpr-swatch)"
            />
          )}
          <span className="zpr:min-w-0 zpr:flex-1">
            <span className="zpr:block zpr:text-xs zpr:text-muted">
              {row.row.label}
            </span>
            <span className="zpr:line-clamp-2">
              <Words pieces={piecesOf(row.row.text, row.row.matches)} />
            </span>
          </span>
          <PageOf pageIndex={row.row.target.pageIndex} />
        </button>
      );
  }
}

function Recent(): JSX.Element {
  const { host, actions, recent } = useChrome();
  const words = useAtomValue(recent);
  return (
    <div
      ref={useFocusReturn<HTMLDivElement>()}
      hidden={words.length === 0}
      data-zpr-part="search-recent"
      className="zpr:p-1"
    >
      <div className="zpr:flex zpr:items-center zpr:justify-between zpr:ps-2 zpr:text-xs zpr:text-muted">
        {host.t("pdf_reader_search_recent")}
        <IconButton
          icon="lucide-trash-2"
          part="search-recent-clear"
          label={host.t("pdf_reader_search_recent_clear")}
          onClick={() => actions.clearRecent()}
        />
      </div>
      {words.map((query) => (
        <button
          key={query}
          type="button"
          data-zpr-control
          onClick={() => actions.searchFor(query)}
          className={ROW}
        >
          <Icon name="lucide-history" />
          <span className="zpr:min-w-0 zpr:flex-1 zpr:truncate">{query}</span>
        </button>
      ))}
    </div>
  );
}

function Results(props: { readonly results: SearchResults }): JSX.Element {
  const { host, choices, searchDisplay } = useChrome();
  const { results } = props;
  const { at, isWordByWord } = results;
  const display = useAtomValue(searchDisplay);
  const rows = rowsOf(results, useAtomValue(choices), display);
  const list = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scroller = list.current!.parentElement!;
    const row = scroller
      .querySelector("[aria-current]")
      ?.getBoundingClientRect();
    if (!row) return;
    const { localY } = clientFrame(scroller);
    scroller.scrollBy({
      top: (localY(row.top) + localY(row.bottom) - scroller.clientHeight) / 2,
      behavior: "instant",
    });
  }, [at, display]);
  return (
    <div ref={list} data-zpr-part="search-list" className="zpr:px-1 zpr:pb-1">
      {isWordByWord && results.hits.total > 0 && (
        <p className="zpr:px-2 zpr:py-1.5 zpr:text-sm zpr:text-muted">
          {host.t("pdf_reader_search_loose")}
        </p>
      )}
      {rows.map((row) => (
        <Row key={row.id} row={row} at={at} />
      ))}
    </div>
  );
}

export function SearchList(): JSX.Element {
  const { host, results, state } = useChrome();
  const shown = useAtomValue(results);
  const { query, phase } = useAtomValue(state).find;
  return (
    <div
      ref={useFocusReturn<HTMLDivElement>()}
      className="zpr:min-h-0 zpr:overflow-y-auto zpr:overscroll-contain zpr:bg-pop"
    >
      {query === "" && <Recent />}
      {shown && <Results results={shown} />}
      {!shown && phase === "pending" && (
        <p className="zpr:px-3 zpr:py-2 zpr:text-sm zpr:text-muted">
          {host.t("pdf_reader_search_pending")}
        </p>
      )}
    </div>
  );
}

export function SearchPanel(): JSX.Element {
  const { shell, state } = useChrome();
  const { folded } = useAtomValue(shell);
  const { find } = useAtomValue(state);
  return (
    <div
      ref={useFocusReturn<HTMLDivElement>()}
      role="search"
      data-zpr-part="search-panel"
      className="zpr:flex zpr:max-h-105 zpr:w-96 zpr:max-w-full zpr:flex-col zpr:overflow-hidden zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:shadow-md"
    >
      <div className="zpr:flex zpr:items-center zpr:gap-1 zpr:p-1.5">
        <Field />
        <Count find={find} />
        <Steps find={find} />
        <Options />
        <Close />
      </div>
      {!folded && <SearchList />}
    </div>
  );
}
