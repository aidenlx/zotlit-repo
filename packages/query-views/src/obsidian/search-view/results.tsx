import type { CitingList } from "#core/search-view/citing.ts";
import type {
  Ask,
  Hit,
  Marked,
  Paper,
  PaperMeta,
  Shown,
} from "#core/search-view/model.ts";
import { useAtomValue } from "@effect/atom-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { Fragment, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { menuAfterStillDrag } from "@zotlit/obsidian-kit/menu.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import type { Ranges, Segment } from "@zotlit/plugin-kernel/match-snippet.ts";
import {
  fromFirstMatch,
  matchSnippet,
} from "@zotlit/plugin-kernel/match-snippet.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";
import type { CitingPaper } from "@zotlit/zotero-reads/contract/rpc.ts";

import { pdfNoteText, searchesPdfs } from "./pdf-note.ts";
import type { Extending, Reading } from "./runner.ts";
import type { SearchSurface } from "./surface.ts";
import { FOCUS, PLAIN } from "./surface.ts";

import { lightThemeBar } from "#core/search-view/bar-color.ts";
import { citedCount, listOf, settledIn } from "#core/search-view/citing.ts";
import {
  annotationLines,
  emptyAnnotationLabel,
  hitLabel,
  hitName,
  matchesName,
  pageLabelText,
} from "#core/search-view/hits.ts";
import {
  atLeast,
  countText,
  focusAfterMore,
  moreHits,
  moreHitsText,
} from "#core/search-view/presentation.ts";
import { PHONE_TAP } from "#obsidian/phone-tap.ts";

const MARK = cn(
  "zt:rounded-xs zt:bg-(--highlight-background) zt:px-px zt:text-inherit",
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- Mark and MarkText are the system colors of a match under forced colors, which no theme token names.
  "zt:forced-colors:bg-[Mark] zt:forced-colors:text-[MarkText] zt:forced-color-adjust-none",
);

const whole = (text: string, ranges: Ranges) =>
  matchSnippet(text, ranges, Infinity);

/** A title shows whole; the text of a hit starts shortly before its first match, so that the match is in its first line. */
function MarkedText({
  marked,
  from = whole,
}: {
  marked: Marked;
  from?: (text: string, ranges: Ranges) => readonly Segment[];
}) {
  return from(marked.text, marked.ranges).map(({ text, marked: match }, at) =>
    match ? (
      <mark key={at} className={MARK}>
        {text}
      </mark>
    ) : (
      <Fragment key={at}>{text}</Fragment>
    ),
  );
}

const USER_TEXT = cn("zt:[overflow-wrap:anywhere] zt:[unicode-bidi:plaintext]");

const ROW = cn(
  "zt:rounded-(--radius-s) zt:px-(--zt-sv-row) zt:py-(--size-4-1) zt:[.is-phone_&]:py-(--size-4-2)",
);

const HIT = cn(
  PLAIN,
  FOCUS,
  ROW,
  "zt:relative zt:grid zt:cursor-(--cursor) zt:grid-cols-[var(--zt-sv-bar)_minmax(0,1fr)_auto] zt:items-baseline zt:gap-x-[calc(var(--zt-sv-step)-var(--zt-sv-bar))] zt:leading-snug zt:text-(--text-normal) zt:no-underline zt:hover:bg-(--background-modifier-hover)",
  PHONE_TAP,
);

const BAR = cn(
  "zt:col-start-1 zt:row-start-1 zt:w-(--zt-sv-bar) zt:self-stretch zt:rounded-full zt:forced-color-adjust-none",
);

const LABEL = cn(
  "zt:col-start-3 zt:row-start-1 zt:self-baseline zt:text-(length:--font-ui-smaller) zt:leading-snug zt:whitespace-nowrap zt:text-(--text-muted) zt:tabular-nums",
);

const COMMENT = cn(
  USER_TEXT,
  "zt:block zt:truncate zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
);

function HitText({ hit }: { hit: Hit }) {
  switch (hit.kind) {
    case "annotation": {
      const label = emptyAnnotationLabel(hit);
      if (label !== null)
        return <span className="zt:text-(--text-muted)">{label}</span>;
      const { first, firstIsComment, comment } = annotationLines(hit);
      return (
        <>
          <span className={cn(USER_TEXT, "zt:line-clamp-2")}>
            {firstIsComment && (
              <span className="zt:sr-only">{m.search_view_comment()} </span>
            )}
            <MarkedText marked={first} from={fromFirstMatch} />
          </span>
          {comment && (
            <span className={COMMENT} data-search-comment="">
              <span className="zt:sr-only">{m.search_view_comment()} </span>
              <MarkedText marked={comment} from={fromFirstMatch} />
            </span>
          )}
        </>
      );
    }
    case "page":
      return (
        <span className={cn(USER_TEXT, "zt:line-clamp-2")}>
          <MarkedText marked={hit.text} from={fromFirstMatch} />
        </span>
      );
    case "abstract":
    case "match":
      return (
        <span className={cn(USER_TEXT, "zt:block zt:truncate")}>
          <MarkedText marked={hit.text} from={fromFirstMatch} />
        </span>
      );
  }
}

function HitRow({
  surface,
  paper,
  hit,
}: {
  surface: SearchSurface;
  paper: Paper;
  hit: Hit;
}) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    surface.openHit(paper, hit, event.nativeEvent);
  };
  const label = hitLabel(hit);
  const bar =
    hit.kind === "annotation" && hit.color !== null
      ? ({
          "--zt-hit-color": hit.color,
          "--zt-hit-bar": lightThemeBar(hit.color) ?? hit.color,
        } as CSSProperties)
      : undefined;
  return (
    <a
      className={HIT}
      href={surface.hitHref(paper, hit) ?? undefined}
      data-search-hit={hit.kind}
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      <span className="zt:sr-only">{hitName(hit)}: </span>
      <span
        aria-hidden="true"
        data-search-bar=""
        style={bar}
        className={cn(
          BAR,
          bar && "zt:bg-(--zt-hit-bar) zt:in-[.theme-dark]:bg-(--zt-hit-color)",
        )}
      />
      <span
        className="zt:col-start-2 zt:row-start-1 zt:block zt:min-w-0"
        data-search-text=""
      >
        <HitText hit={hit} />
      </span>
      {label !== null && (
        <span aria-hidden="true" className={LABEL} data-search-label="">
          {label}
        </span>
      )}
    </a>
  );
}

/* oxlint-disable zotlit-css/native-control-layout -- Show more takes its whole look from these utilities; style.css reverts Obsidian's button rules for it. */
const MORE = cn(
  PLAIN,
  FOCUS,
  "zt:inline-flex zt:min-h-6 zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:self-start zt:rounded-(--radius-s) zt:px-(--zt-sv-row) zt:text-start zt:text-(length:--font-ui-smaller) zt:font-(--font-medium) zt:text-(--text-muted) zt:hover:bg-(--background-modifier-hover) zt:hover:text-(--text-normal) zt:aria-busy:opacity-60 zt:[.is-phone_&]:min-h-(--touch-size-m)",
);

/* oxlint-enable zotlit-css/native-control-layout */

function MoreButton({
  reading,
  failed,
  onClick,
  className,
  children,
}: {
  reading: Reading | null;
  failed: string;
  onClick: () => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn(MORE, className)}
      aria-busy={reading === "loading" || undefined}
      data-search-more=""
      onClick={() => {
        if (reading !== "loading") onClick();
      }}
    >
      {reading === "failed" ? (
        <span className="zt:text-error-text">{failed}</span>
      ) : (
        <>
          <Icon name="chevron-down" size={12} />
          {children}
        </>
      )}
    </button>
  );
}

function PaperMetaLine({
  meta: { creators, year },
  citedBy,
}: {
  meta: PaperMeta;
  /** Never truncates: the creators do, and the narrowest pane wraps it. */
  citedBy: ReactNode;
}) {
  const bare = creators === null && year === null;
  if (bare && citedBy === null) return null;
  return (
    <span
      className={cn(
        "zt:col-start-1 zt:row-start-2 zt:flex zt:min-w-0 zt:flex-wrap zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
        citedBy !== null && "zt:col-end-3",
      )}
      data-search-meta=""
    >
      {!bare && (
        <span className="zt:flex zt:max-w-max zt:min-w-0 zt:grow zt:basis-24">
          {creators !== null && (
            <span className={cn(USER_TEXT, "zt:min-w-0 zt:truncate")}>
              {creators}
            </span>
          )}
          <span className="zt:shrink-0 zt:whitespace-pre zt:tabular-nums">
            {creators !== null && year !== null && " · "}
            {year}
            {citedBy !== null && " · "}
          </span>
        </span>
      )}
      {citedBy}
    </span>
  );
}

/* oxlint-disable zotlit-css/native-control-layout -- the count of a paper takes its whole look from these utilities; style.css reverts Obsidian's button rules for it. */
const COUNT = cn(
  PLAIN,
  FOCUS,
  PHONE_TAP,
  "zt:relative zt:col-start-2 zt:row-start-1 zt:inline-flex zt:h-5 zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:self-baseline zt:rounded-full zt:bg-(--background-modifier-hover) zt:ps-1.75 zt:pe-1 zt:text-(length:--font-ui-smaller) zt:text-(--text-muted) zt:tabular-nums zt:hover:text-(--text-normal) zt:[.is-phone_&]:h-7 zt:[.is-phone_&]:ps-2.5 zt:[.is-phone_&]:pe-1.5",
);

/* oxlint-enable zotlit-css/native-control-layout */

/* oxlint-disable zotlit-css/native-control-layout -- the count of the citing papers takes its whole look from these utilities; style.css reverts Obsidian's button rules for it. */
const CITED_BY = cn(
  PLAIN,
  FOCUS,
  "zt:-my-1 zt:inline-flex zt:min-h-6 zt:shrink-0 zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:rounded-(--radius-s) zt:text-(length:--font-ui-smaller) zt:font-(--font-medium) zt:whitespace-nowrap zt:text-(--text-muted) zt:tabular-nums zt:hover:text-(--text-normal)",
);

/* oxlint-enable zotlit-css/native-control-layout */

const FIRST_CITING = 3;
const REFERENCE_CONTEXT = 30;

const fromReference = (text: string, ranges: Ranges) =>
  fromFirstMatch(text, ranges, REFERENCE_CONTEXT);

function CitingRow({
  surface,
  citing,
}: {
  surface: SearchSurface;
  citing: CitingPaper;
}) {
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    surface.openPage(citing, event.nativeEvent);
  };
  return (
    <a
      className={HIT}
      href={surface.pageHref(citing) ?? undefined}
      data-search-citing={citing.indexedKey}
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      <span className="zt:col-start-2 zt:row-start-1 zt:block zt:min-w-0">
        <span className={cn(USER_TEXT, "zt:line-clamp-2")}>{citing.title}</span>
      </span>
      <span className={LABEL}>{pageLabelText(citing)}</span>
      <span
        className={cn(
          USER_TEXT,
          "zt:col-start-2 zt:col-end-4 zt:row-start-2 zt:line-clamp-2 zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
        )}
      >
        <MarkedText marked={citing.text} from={fromReference} />
      </span>
    </a>
  );
}

const CITING_LINE = cn(
  "zt:m-0 zt:ms-(--zt-sv-step) zt:px-(--zt-sv-row) zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
);

function CitingPapers({
  id,
  surface,
  list,
  settled,
  onRetry,
}: {
  id: string;
  surface: SearchSurface;
  list: CitingList;
  settled: boolean;
  onRetry: () => void;
}) {
  const [all, setAll] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const showsAll = () => {
    flushSync(() => setAll(true));
    section.current
      ?.querySelectorAll<HTMLElement>("[data-search-citing]")
      .item(FIRST_CITING)
      .focus();
  };
  const papers = list._tag === "Read" ? list.papers : [];
  const left = all ? 0 : papers.length - FIRST_CITING;
  return (
    <div
      id={id}
      ref={section}
      className="zt:flex zt:flex-col"
      aria-busy={list._tag === "Reading" || undefined}
      data-search-citing-papers={list._tag}
    >
      <p className={CITING_LINE}>{m.search_view_cited_by_source()}</p>
      {!settled && (
        <p className={CITING_LINE} data-search-citing-unsettled="">
          {m.search_view_cited_by_unsettled()}
        </p>
      )}
      {list._tag === "Failed" && (
        <MoreButton
          reading="failed"
          failed={m.search_view_cited_by_failed()}
          className="zt:ms-(--zt-sv-step)"
          onClick={onRetry}
        />
      )}
      {(left > 0 ? papers.slice(0, FIRST_CITING) : papers).map((citing) => (
        <CitingRow key={citing.indexedKey} surface={surface} citing={citing} />
      ))}
      {left > 0 && (
        <MoreButton
          reading={null}
          failed=""
          className="zt:ms-(--zt-sv-step)"
          onClick={showsAll}
        >
          {m.search_view_cited_by_more({ count: left })}
        </MoreButton>
      )}
    </div>
  );
}

const TITLE = cn(
  PLAIN,
  FOCUS,
  USER_TEXT,
  PHONE_TAP,
  "zt:relative zt:block zt:cursor-(--cursor-link) zt:rounded-(--radius-s) zt:leading-title zt:font-(--font-semibold) zt:text-balance zt:text-(--text-normal) zt:no-underline zt:hover:underline",
);

function PaperRow({
  surface,
  paper,
  lowerBound,
  reading,
}: {
  surface: SearchSurface;
  paper: Paper;
  lowerBound: boolean;
  reading: Reading | null;
}) {
  const [open, setOpen] = useState(true);
  const hitsId = useUniqueId();
  const hitsRef = useRef<HTMLDivElement>(null);
  const focusAt = useRef<number | null>(null);
  const more = moreHits(paper, lowerBound);
  const hasMore = more !== null;
  useLayoutEffect(() => {
    const from = focusAt.current;
    if (from === null) return;
    const at = focusAfterMore({
      from,
      count: paper.hits.length,
      more: hasMore,
    });
    if (at === null) return;
    focusAt.current = null;
    hitsRef.current
      ?.querySelectorAll<HTMLElement>("[data-search-hit]")
      .item(at)
      ?.focus();
  }, [paper.hits.length, hasMore]);
  const citing = useAtomValue(surface.citing.state);
  const citedBy = citedCount(citing, paper.key);
  const citingList = citedBy === 0 ? null : listOf(citing, paper.key);
  const citingId = useUniqueId();
  const citedByRef = useRef<HTMLButtonElement>(null);
  const openPaper = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    surface.openPaper(paper, event.nativeEvent);
  };
  return (
    <section data-search-paper={paper.key}>
      <div
        className={cn(
          ROW,
          "zt:grid zt:grid-cols-[minmax(0,1fr)_auto] zt:gap-x-(--size-4-2)",
        )}
        onContextMenu={(event) => {
          event.preventDefault();
          surface.paperMenu(paper, event.currentTarget, event.nativeEvent);
        }}
        onKeyDown={(event) => {
          if (event.key !== "F10" || !event.shiftKey) return;
          event.preventDefault();
          surface.paperMenu(paper, event.currentTarget, null);
        }}
      >
        <h3
          className={cn(
            PLAIN,
            "zt:col-start-1 zt:row-start-1 zt:m-0 zt:text-(length:--font-ui-small)",
          )}
        >
          <a
            className={TITLE}
            href={surface.paperHref(paper) ?? undefined}
            data-search-title=""
            onDragStart={(event) => menuAfterStillDrag(event.nativeEvent)}
            onClick={openPaper}
            onAuxClick={(event) => {
              if (event.button === 1) openPaper(event);
            }}
          >
            <span className="zt:line-clamp-2">
              <MarkedText marked={paper.title} />
            </span>
          </a>
        </h3>
        <PaperMetaLine
          meta={paper.meta}
          citedBy={
            citedBy === 0 ? null : (
              <button
                ref={citedByRef}
                type="button"
                className={CITED_BY}
                aria-expanded={citingList !== null}
                aria-controls={citingList === null ? undefined : citingId}
                data-search-cited-by=""
                onClick={() => surface.citing.toggle(paper.key)}
              >
                {m.search_view_cited_by({ count: citedBy })}
                <Icon
                  name="chevron-down"
                  size={12}
                  className={cn(
                    citingList === null && "zt:-rotate-90 zt:rtl:rotate-90",
                  )}
                />
              </button>
            )
          }
        />
        {paper.hits.length > 0 && (
          <button
            type="button"
            className={COUNT}
            aria-expanded={open}
            aria-controls={hitsId}
            aria-label={matchesName(paper, lowerBound)}
            data-search-count=""
            onClick={() => setOpen(!open)}
          >
            {countText(paper.matchCount, lowerBound)}
            <Icon
              name="chevron-down"
              size={12}
              className={cn(!open && "zt:-rotate-90 zt:rtl:rotate-90")}
            />
          </button>
        )}
      </div>
      {citingList !== null && (
        <CitingPapers
          id={citingId}
          surface={surface}
          list={citingList}
          settled={settledIn(citing)}
          onRetry={() => {
            citedByRef.current?.focus();
            surface.citing.retry(paper.key);
          }}
        />
      )}
      {paper.hits.length > 0 && (
        <div
          id={hitsId}
          ref={hitsRef}
          hidden={!open}
          className="zt:flex zt:flex-col"
        >
          {paper.hits.map((hit) => (
            <HitRow key={hit.key} surface={surface} paper={paper} hit={hit} />
          ))}
          {more && (
            <MoreButton
              reading={reading}
              failed={m.search_view_more_failed()}
              className="zt:ms-(--zt-sv-step)"
              onClick={() => {
                focusAt.current = paper.hits.length;
                surface.runner.moreHits(paper);
              }}
            >
              {moreHitsText(more)}
            </MoreButton>
          )}
        </div>
      )}
    </section>
  );
}

const readingIn = (extending: Extending, shown: Shown) =>
  extending.ask === shown.ask ? extending : null;

export function Papers({
  surface,
  shown,
  busy,
  stale,
  extending,
}: {
  surface: SearchSurface;
  shown: Shown;
  busy: boolean;
  stale: boolean;
  extending: Extending;
}) {
  const reads = readingIn(extending, shown);
  const lowerBound = atLeast(shown);
  const list = useRef<HTMLDivElement>(null);
  const focusFrom = useRef<{ ask: Ask; from: number } | null>(null);
  useLayoutEffect(() => {
    const pending = focusFrom.current;
    if (pending === null) return;
    if (pending.ask !== shown.ask) {
      focusFrom.current = null;
      return;
    }
    const at = focusAfterMore({
      from: pending.from,
      count: shown.papers.length,
      more: shown.more,
    });
    if (at === null) return;
    focusFrom.current = null;
    list.current
      ?.querySelectorAll<HTMLElement>("[data-search-title]")
      .item(at)
      ?.focus();
  }, [shown]);
  return (
    <div
      ref={list}
      className="zt:flex zt:flex-col zt:gap-(--size-4-2) zt:data-stale:opacity-60 zt:[.is-phone_&]:gap-(--size-4-4)"
      aria-busy={busy || undefined}
      data-stale={stale ? "" : undefined}
      data-search-papers=""
    >
      {shown.papers.map((paper) => (
        <PaperRow
          key={paper.key}
          surface={surface}
          paper={paper}
          lowerBound={lowerBound}
          reading={reads?.hits.get(paper.key) ?? null}
        />
      ))}
      {shown.more && (
        <MoreButton
          reading={reads?.papers ?? null}
          failed={m.search_view_more_papers_failed()}
          onClick={() => {
            focusFrom.current = {
              ask: shown.ask,
              from: shown.papers.length,
            };
            surface.runner.morePapers();
          }}
        >
          {m.search_view_more_papers()}
        </MoreButton>
      )}
    </div>
  );
}

const MESSAGE = cn(
  "zt:px-(--zt-sv-row) zt:py-(--size-4-2) zt:leading-normal zt:text-(--text-muted)",
);

/* oxlint-disable zotlit-css/native-control-layout -- an example of the help takes its whole look from these utilities; style.css reverts Obsidian's button rules for it. */
const EXAMPLE = cn(
  PLAIN,
  FOCUS,
  "zt:flex zt:min-h-6 zt:cursor-(--cursor) zt:items-center zt:rounded-(--radius-s) zt:text-start zt:hover:text-(--text-normal) zt:[.is-phone_&]:min-h-(--touch-size-m)",
);
/* oxlint-enable zotlit-css/native-control-layout */

const HELP = [
  ['"working memory"', () => m.search_view_help_phrase()],
  ["attention -survey", () => m.search_view_help_exclude()],
  ["author:Posner", () => m.search_view_help_author()],
  ["year:2015..2020", () => m.search_view_help_year()],
  ["tag:method", () => m.search_view_help_tag()],
  ["color:red", () => m.search_view_help_color()],
] as const;

function PdfNote({ surface }: { surface: SearchSurface }) {
  const pdfs = useAtomValue(surface.pdfTexts);
  const text = pdfNoteText(pdfs);
  return (
    text !== null && (
      <p
        className="zt:m-0 zt:mt-(--size-4-2)"
        data-search-pdfs={pdfs?._tag ?? ""}
      >
        {text}
      </p>
    )
  );
}

export function Help({ surface }: { surface: SearchSurface }) {
  const readsPdfs = searchesPdfs(useAtomValue(surface.pdfTexts));
  return (
    <div className={MESSAGE} data-search-help="">
      <p className="zt:m-0">
        {readsPdfs
          ? m.search_view_help_intro_pdfs()
          : m.search_view_help_intro()}
      </p>
      <ul className="zt:m-0 zt:mt-(--size-4-2) zt:flex zt:list-none zt:flex-col zt:items-start zt:gap-(--size-2-1) zt:p-0">
        {HELP.map(([example, text]) => (
          <li key={example}>
            <button
              type="button"
              className={EXAMPLE}
              onClick={() => {
                surface.change({ typed: example });
                surface.focusSearch();
              }}
            >
              <span className="zt:flex zt:items-baseline zt:gap-(--size-4-2)">
                <code className="zt:shrink-0 zt:font-(family-name:--font-monospace) zt:text-(length:--font-ui-smaller) zt:whitespace-nowrap zt:text-(--text-normal)">
                  {example}
                </code>
                <span>{text()}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <PdfNote surface={surface} />
    </div>
  );
}

export function NothingFound({
  surface,
  text,
  cut,
  stale,
  allKinds,
}: {
  surface: SearchSurface;
  text: { readonly title: string; readonly hint: string };
  cut: boolean;
  stale: boolean;
  allKinds: boolean;
}) {
  return (
    <div
      className={cn(MESSAGE, "zt:data-stale:opacity-60")}
      data-search-nothing={cut ? "cut" : ""}
      data-stale={stale ? "" : undefined}
    >
      <p className="zt:m-0 zt:font-(--font-medium) zt:text-(--text-normal)">
        {text.title}
      </p>
      <p className="zt:m-0 zt:mt-(--size-4-1)">{text.hint}</p>
      <PdfNote surface={surface} />
      {allKinds && (
        <Button
          className="zt:mt-(--size-4-2)"
          data-search-all-kinds=""
          onClick={(event) => {
            const view = event.currentTarget.closest("[data-search-view]");
            surface.change({ kinds: [] });
            view?.querySelector<HTMLElement>("[data-search-kind]")?.focus();
          }}
        >
          {m.search_view_search_all_kinds()}
        </Button>
      )}
    </div>
  );
}
