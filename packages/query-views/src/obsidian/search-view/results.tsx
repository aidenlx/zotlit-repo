import type {
  Ask,
  Hit,
  Paper,
  PaperMeta,
  Shown,
} from "#core/search-view/model.ts";
import { useAtomValue } from "@effect/atom-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@zotlit/obsidian-kit/components/obsidian/button.tsx";
import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { menuAfterStillDrag } from "@zotlit/obsidian-kit/menu.ts";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import { fromFirstMatch } from "@zotlit/plugin-kernel/match-snippet.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";

import type { SearchedPdfs } from "./pdf-note.ts";
import { pdfNoteText, searchesPdfs } from "./pdf-note.ts";
import type { Extending, Reading } from "./runner.ts";
import type { SearchSurface } from "./surface.ts";

import { citedCount, listOf, settledIn } from "#core/citing-papers/citing.ts";
import { lacksPageText } from "#core/search-view/answer.ts";
import { lightThemeBar } from "#core/search-view/bar-color.ts";
import { citationLines } from "#core/search-view/citation-lines.ts";
import {
  annotationLines,
  emptyAnnotationLabel,
  hitLabel,
  hitName,
  matchesName,
} from "#core/search-view/hits.ts";
import {
  atLeast,
  countText,
  focusAfterMore,
  moreHits,
  moreHitsText,
} from "#core/search-view/presentation.ts";
import { drawnMarkup } from "#core/title-markup.ts";
import { CitingPapers } from "#obsidian/citing-papers/list.tsx";
import { PlaceRow } from "#obsidian/citing-papers/place-row.tsx";
import {
  FOCUS,
  HIT,
  LABEL,
  MarkedText,
  MoreButton,
  PLAIN,
  ROW,
  USER_TEXT,
} from "#obsidian/citing-papers/row.tsx";
import { PHONE_TAP } from "#obsidian/phone-tap.ts";
import { LineAction, SettingLink } from "#obsidian/setting-link.tsx";

const BAR = lazyClasses(() =>
  cn(
    "zt:col-start-1 zt:row-start-1 zt:w-(--zt-sv-bar) zt:self-stretch zt:rounded-full zt:forced-color-adjust-none",
  ),
);

const COMMENT = lazyClasses(() =>
  cn(
    USER_TEXT(),
    "zt:block zt:truncate zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
  ),
);

const NOTICE = lazyClasses(() =>
  cn(
    "zt:block zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
  ),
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
          <span className={cn(USER_TEXT(), "zt:line-clamp-2")}>
            {firstIsComment && (
              <span className="zt:sr-only">{m.search_view_comment()} </span>
            )}
            <MarkedText marked={first} from={fromFirstMatch} markup />
          </span>
          {comment && (
            <span className={COMMENT()} data-search-comment="">
              <span className="zt:sr-only">{m.search_view_comment()} </span>
              <MarkedText marked={comment} from={fromFirstMatch} markup />
            </span>
          )}
        </>
      );
    }
    case "page":
      if (hit.text === null)
        return (
          <span className="zt:block zt:h-[2lh]" data-search-page-reading="" />
        );
      return (
        <>
          <span className={cn(USER_TEXT(), "zt:line-clamp-2")}>
            <MarkedText marked={hit.text} from={fromFirstMatch} />
          </span>
          {hit.isGarbled && (
            <span className={NOTICE()}>{m.search_view_hit_page_garbled()}</span>
          )}
          {hit.isWithoutFile && (
            <span
              className={cn(
                NOTICE(),
                "zt:mt-0.5 zt:flex zt:items-center zt:gap-1",
              )}
              data-search-without-file=""
            >
              <Icon name="monitor" size={14} className="zt:shrink-0" />
              {m.search_view_hit_page_without_file()}
            </span>
          )}
        </>
      );
    case "abstract":
    case "match":
      return (
        <span className={cn(USER_TEXT(), "zt:block zt:truncate")}>
          <MarkedText marked={hit.text} from={fromFirstMatch} />
        </span>
      );
  }
}

const HIT_MENU = lazyClasses(() =>
  cn(
    "zt:absolute zt:end-1 zt:top-(--size-2-1) zt:p-1 zt:opacity-0 zt:group-focus-within/hit:opacity-100 zt:group-hover/hit:opacity-100 zt:motion-safe:transition-opacity zt:pointer-coarse:opacity-100 zt:in-[.has-active-menu]:opacity-100 zt:[&.has-active-menu]:opacity-100",
  ),
);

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
    <div
      className="zt:group/hit zt:relative"
      onContextMenu={(event) => {
        event.preventDefault();
        surface.hitMenu(paper, hit, {
          row: event.currentTarget,
          event: event.nativeEvent,
        });
      }}
      onKeyDown={(event) => {
        if (event.key !== "F10" || !event.shiftKey) return;
        event.preventDefault();
        surface.hitMenu(paper, hit, { row: event.currentTarget, event: null });
      }}
    >
      <a
        className={cn(HIT(), "zt:pe-8")}
        href={surface.hitHref(paper, hit) ?? undefined}
        data-search-hit={hit.kind}
        onDragStart={(event) => menuAfterStillDrag(event.nativeEvent)}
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
            BAR(),
            bar &&
              "zt:bg-(--zt-hit-bar) zt:in-[.theme-dark]:bg-(--zt-hit-color)",
          )}
        />
        <span
          className="zt:col-start-2 zt:row-start-1 zt:block zt:min-w-0"
          data-search-text=""
        >
          <HitText hit={hit} />
        </span>
        {label !== null && (
          <span aria-hidden="true" className={LABEL()} data-search-label="">
            {label}
          </span>
        )}
      </a>
      <IconButton
        icon="more-horizontal"
        size="s"
        className={HIT_MENU()}
        aria-haspopup="menu"
        data-search-hit-menu=""
        {...tooltipAttrs(m.annot_view_more_tooltip())}
        onClick={(event) =>
          surface.hitMenu(paper, hit, {
            row: event.currentTarget,
            event: event.nativeEvent,
          })
        }
      />
    </div>
  );
}

const PLACE_READING = lazyClasses(() =>
  cn(
    ROW(),
    "zt:h-[calc(5lh+2*var(--size-4-1))] zt:@min-[24rem]:h-[calc(3lh+2*var(--size-4-1))] zt:text-(length:--font-ui-smaller) zt:leading-snug",
  ),
);

const TERM_NAMES = {
  cites: m.search_view_place_cites,
  citedby: m.search_view_place_cited_by,
};

function CitationRows({
  surface,
  paper,
  terms,
}: {
  surface: SearchSurface;
  paper: Paper;
  terms: Shown["terms"];
}) {
  const places = useAtomValue(surface.places);
  return citationLines(terms, paper.key, places).map((line, at) =>
    line._tag === "Reading" ? (
      <div key={at} className="zt:@container" data-citation-reading="">
        <div className={PLACE_READING()} />
      </div>
    ) : (
      <PlaceRow
        key={at}
        readers={surface.readers}
        place={line.place}
        heading={
          line.term && (
            <span
              className={cn(
                USER_TEXT(),
                "zt:block zt:truncate zt:text-(length:--font-ui-smaller) zt:leading-snug zt:font-(--font-medium)",
              )}
            >
              {TERM_NAMES[line.term.key]({
                title: drawnMarkup({ text: line.term.name, ranges: [] }).text,
              })}
            </span>
          )
        }
      />
    ),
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
            <span className={cn(USER_TEXT(), "zt:min-w-0 zt:truncate")}>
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

/* oxlint-disable zotlit-css/native-control-layout -- the count of a paper takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const COUNT = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    PHONE_TAP(),
    "zt:relative zt:col-start-2 zt:row-start-1 zt:inline-flex zt:h-5 zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:self-baseline zt:rounded-full zt:bg-(--background-modifier-hover) zt:ps-1.75 zt:pe-1 zt:text-(length:--font-ui-smaller) zt:text-(--text-muted) zt:tabular-nums zt:hover:text-(--text-normal) zt:[.is-phone_&]:h-7 zt:[.is-phone_&]:ps-2.5 zt:[.is-phone_&]:pe-1.5",
  ),
);

/* oxlint-enable zotlit-css/native-control-layout */

/* oxlint-disable zotlit-css/native-control-layout -- the count of the citing papers takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const CITED_BY = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    "zt:-my-1 zt:inline-flex zt:min-h-6 zt:shrink-0 zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:rounded-(--radius-s) zt:text-(length:--font-ui-smaller) zt:font-(--font-medium) zt:whitespace-nowrap zt:text-(--text-muted) zt:tabular-nums zt:hover:text-(--text-normal)",
  ),
);

/* oxlint-enable zotlit-css/native-control-layout */

const TITLE = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    USER_TEXT(),
    PHONE_TAP(),
    "zt:relative zt:block zt:cursor-(--cursor-link) zt:rounded-(--radius-s) zt:leading-title zt:font-(--font-semibold) zt:text-balance zt:text-(--text-normal) zt:no-underline zt:hover:underline",
  ),
);

function PaperRow({
  surface,
  paper,
  terms,
  lowerBound,
  reading,
}: {
  surface: SearchSurface;
  paper: Paper;
  terms: Shown["terms"];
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
          ROW(),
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
            PLAIN(),
            "zt:col-start-1 zt:row-start-1 zt:m-0 zt:text-(length:--font-ui-small)",
          )}
        >
          <a
            className={TITLE()}
            href={surface.paperHref(paper) ?? undefined}
            data-search-title=""
            onDragStart={(event) => menuAfterStillDrag(event.nativeEvent)}
            onClick={openPaper}
            onAuxClick={(event) => {
              if (event.button === 1) openPaper(event);
            }}
          >
            <span className="zt:line-clamp-2">
              <MarkedText marked={paper.title} markup />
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
                className={CITED_BY()}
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
            className={COUNT()}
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
          readers={surface.readers}
          list={citingList}
          settled={settledIn(citing)}
          onRetry={() => {
            citedByRef.current?.focus();
            surface.citing.retry(paper.key);
          }}
        />
      )}
      <CitationRows surface={surface} paper={paper} terms={terms} />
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
  const { runner } = surface;
  useEffect(() => {
    const view = list.current?.ownerDocument.defaultView;
    const unread = new Set(
      shown.papers.filter(lacksPageText).map(({ key }) => key),
    );
    if (!list.current || !view || unread.size === 0) return;
    const observer = new view.IntersectionObserver(
      (rows) => {
        const near = rows.flatMap(({ isIntersecting, target }) =>
          isIntersecting ? [(target as HTMLElement).dataset.searchPaper!] : [],
        );
        if (near.length > 0) runner.readPageTexts(near);
      },
      {
        root: list.current.closest("[data-search-scroll]"),
        rootMargin: "50% 0px",
      },
    );
    for (const row of list.current.querySelectorAll<HTMLElement>(
      "[data-search-paper]",
    ))
      if (unread.has(row.dataset.searchPaper!)) observer.observe(row);
    return () => observer.disconnect();
  }, [shown, runner]);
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
          terms={shown.terms}
          lowerBound={lowerBound || paper.matchCountAtLeast}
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

const MESSAGE = lazyClasses(() =>
  cn(
    "zt:px-(--zt-sv-row) zt:py-(--size-4-2) zt:leading-normal zt:text-(--text-muted)",
  ),
);

/* oxlint-disable zotlit-css/native-control-layout -- an example of the help takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const EXAMPLE = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    "zt:flex zt:min-h-6 zt:cursor-(--cursor) zt:items-center zt:rounded-(--radius-s) zt:text-start zt:hover:text-(--text-normal) zt:[.is-phone_&]:min-h-(--touch-size-m)",
  ),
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

export function PdfAction({
  surface,
  pdfs,
}: {
  surface: SearchSurface;
  pdfs: SearchedPdfs["_tag"] | undefined;
}) {
  switch (pdfs) {
    case "CloudFailed":
      return (
        <LineAction data-search-retry="" onClick={() => surface.runner.again()}>
          {m.search_view_try_again()}
        </LineAction>
      );
    case "CloudNoZotero":
    case "CloudNoPlan":
      return (
        <SettingLink
          row={m.settings_account_name()}
          openSetting={surface.openSetting}
        />
      );
    default:
      return null;
  }
}

function PdfNote({
  surface,
  searched,
}: {
  surface: SearchSurface;
  searched: boolean;
}) {
  const pdfs = useAtomValue(surface.pdfs);
  if (!searched && pdfs?._tag === "CloudFailed") return null;
  const text = pdfNoteText(pdfs);
  return (
    text !== null && (
      <p
        className="zt:m-0 zt:mt-(--size-4-2)"
        data-search-pdfs={pdfs?._tag ?? ""}
      >
        {text}
        <PdfAction surface={surface} pdfs={pdfs?._tag} />
      </p>
    )
  );
}

export function Help({ surface }: { surface: SearchSurface }) {
  const readsPdfs = searchesPdfs(useAtomValue(surface.pdfs));
  return (
    <div className={MESSAGE()} data-search-help="">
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
              className={EXAMPLE()}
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
      <PdfNote surface={surface} searched={false} />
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
      className={cn(MESSAGE(), "zt:data-stale:opacity-60")}
      data-search-nothing={cut ? "cut" : ""}
      data-stale={stale ? "" : undefined}
    >
      <p className="zt:m-0 zt:font-(--font-medium) zt:text-(--text-normal)">
        {text.title}
      </p>
      <p className="zt:m-0 zt:mt-(--size-4-1)">{text.hint}</p>
      <PdfNote surface={surface} searched />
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
