import { Keymap } from "obsidian";
import type { MouseEvent, ReactNode } from "react";

import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import { zoteroUri } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import type { Ranges } from "@zotlit/plugin-kernel/match-snippet.ts";
import { fromFirstMatch } from "@zotlit/plugin-kernel/match-snippet.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { CitationPlace } from "@zotlit/zotero-reads/contract/rpc.ts";

import { citationTarget } from "./page-target.ts";
import { HIT, LABEL, MarkedText, USER_TEXT } from "./row.tsx";

import { pageLabelText } from "#core/search-view/hits.ts";

const REFERENCE_CONTEXT = 30;

const fromReference = (text: string, ranges: Ranges) =>
  fromFirstMatch(text, ranges, REFERENCE_CONTEXT);

const TEXT = cn(
  USER_TEXT,
  "zt:block zt:min-w-0 zt:text-(length:--font-ui-smaller) zt:leading-snug zt:text-(--text-muted)",
);

function PlaceText({ place }: { place: CitationPlace }) {
  return place._tag === "Mention" ? (
    <span className={TEXT}>
      <MarkedText marked={place.text} />
    </span>
  ) : (
    <span className={cn(TEXT, "zt:line-clamp-2")}>
      <MarkedText marked={place.text} from={fromReference} />
    </span>
  );
}

function placeDetail(place: CitationPlace): string | null {
  if (place._tag === "Reference") return m.search_view_place_reference();
  return place.count > 1
    ? m.search_view_place_mentions({ count: place.count })
    : null;
}

/** Where a paper cites another one: opens the PDF there. */
export function PlaceRow({
  readers,
  place,
  heading,
}: {
  readers: TargetOpenGesture;
  place: CitationPlace;
  heading: ReactNode;
}) {
  const target = citationTarget(place);
  const detail = placeDetail(place);
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    readers.open(target, Keymap.isModEvent(event.nativeEvent));
  };
  return (
    <a
      className={HIT}
      href={zoteroUri(target) ?? undefined}
      data-citation-place={place._tag}
      onClick={open}
      onAuxClick={(event) => {
        if (event.button === 1) open(event);
      }}
    >
      <span className="zt:col-start-2 zt:row-start-1 zt:block zt:min-w-0">
        {heading}
        <PlaceText place={place} />
      </span>
      <span className={cn(LABEL, "zt:flex zt:flex-col zt:items-end")}>
        <span>{pageLabelText(place)}</span>
        {detail !== null && <span>{detail}</span>}
      </span>
    </a>
  );
}
