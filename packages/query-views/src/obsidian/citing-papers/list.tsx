import type { CitingList } from "#core/citing-papers/citing.ts";
import { Keymap } from "obsidian";
import type { MouseEvent } from "react";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { zoteroUri } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import type { Ranges } from "@zotlit/plugin-kernel/match-snippet.ts";
import { fromFirstMatch } from "@zotlit/plugin-kernel/match-snippet.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { CitingPaper } from "@zotlit/zotero-reads/contract/rpc.ts";

import { pageTarget } from "./page-target.ts";
import { HIT, LABEL, MarkedText, MoreButton, USER_TEXT } from "./row.tsx";

import { pageLabelText } from "#core/search-view/hits.ts";

const FIRST_CITING = 3;
const REFERENCE_CONTEXT = 30;

const fromReference = (text: string, ranges: Ranges) =>
  fromFirstMatch(text, ranges, REFERENCE_CONTEXT);

function CitingRow({
  readers,
  citing,
}: {
  readers: TargetOpenGesture;
  citing: CitingPaper;
}) {
  const target = pageTarget(citing);
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    readers.open(target, Keymap.isModEvent(event.nativeEvent));
  };
  return (
    <a
      className={HIT}
      href={zoteroUri(target) ?? undefined}
      data-citing-paper={citing.indexedKey}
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

export function CitingPapers({
  id,
  readers,
  list,
  settled,
  onRetry,
}: {
  id: string;
  readers: TargetOpenGesture;
  list: CitingList;
  settled: boolean;
  onRetry: () => void;
}) {
  const [all, setAll] = useState(false);
  const section = useRef<HTMLDivElement>(null);
  const showsAll = () => {
    flushSync(() => setAll(true));
    section.current
      ?.querySelectorAll<HTMLElement>("[data-citing-paper]")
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
      data-citing-papers={list._tag}
    >
      <p className={CITING_LINE}>{m.search_view_cited_by_source()}</p>
      {!settled && (
        <p className={CITING_LINE} data-citing-unsettled="">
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
        <CitingRow key={citing.indexedKey} readers={readers} citing={citing} />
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
