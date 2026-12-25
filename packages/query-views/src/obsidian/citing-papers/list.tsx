import type { CitingList } from "#core/citing-papers/citing.ts";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { PlaceRow } from "./place-row.tsx";
import { MoreButton, USER_TEXT } from "./row.tsx";

const FIRST_CITING = 3;

const CITING_LINE = lazyClasses(() =>
  cn(
    "zt:m-0 zt:ms-(--zt-sv-step) zt:px-(--zt-sv-row) zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
  ),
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
      ?.querySelectorAll<HTMLElement>("[data-citing-paper] a")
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
      <p className={CITING_LINE()}>{m.search_view_cited_by_source()}</p>
      {!settled && (
        <p className={CITING_LINE()} data-citing-unsettled="">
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
      {(left > 0 ? papers.slice(0, FIRST_CITING) : papers).map(
        ({ indexedKey, title, place }) => (
          <div key={indexedKey} data-citing-paper={indexedKey}>
            <PlaceRow
              readers={readers}
              place={place}
              heading={
                <span className={cn(USER_TEXT(), "zt:line-clamp-2")}>
                  {title}
                </span>
              }
            />
          </div>
        ),
      )}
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
