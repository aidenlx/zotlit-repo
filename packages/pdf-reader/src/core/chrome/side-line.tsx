/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";

import { ProgressLine } from "@zotlit/ui/progress-line.ts";

import { ChapterDashes, usePageSlider } from "./page-slider.tsx";

import { useChrome } from "#/core/chrome/model.ts";

const RAIL_GAP_PX = 16;

function lowestClearOfRail(line: HTMLElement | null): string {
  const rail = line
    ?.closest("[data-zpr-part='viewport']")
    ?.querySelector("[data-zpr-part='rail']");
  if (!line || !rail) return "100%";
  const { top } = line.getBoundingClientRect();
  return `${rail.getBoundingClientRect().top - top - RAIL_GAP_PX}px`;
}

export function SideLine(): JSX.Element | null {
  const { progress: progressAtom, actions } = useChrome();
  const progress = useAtomValue(progressAtom);
  const { lineRef, slider } = usePageSlider();
  const thumbRef = useRef<HTMLSpanElement>(null);
  const [lowest, setLowest] = useState<string | null>(null);
  if (!progress || progress.shownShare === 1) return null;
  const { shownShare, chapterStarts, chapter } = progress;
  return (
    <div
      ref={lineRef}
      onWheel={(event) => actions.turnWheel(event)}
      style={{ "--zpr-thumb": `max(36px, ${shownShare * 100}%)` }}
      className="zpr:absolute zpr:end-0 zpr:top-0 zpr:bottom-(--zpr-lower-room,0px) zpr:z-10 zpr:w-3"
    >
      <ProgressLine
        {...slider}
        data-zpr-part="side-line"
        orientation="vertical"
        thumb={thumbRef}
        onSlide={(at) => actions.slideTo(at)}
        onHeldChange={(held) =>
          setLowest(held ? lowestClearOfRail(lineRef.current) : null)
        }
        className="zpr:group zpr:@container-[size]/side-line zpr:absolute zpr:[--no-tooltip:true] zpr:inset-0 zpr:focus-visible:outline-2 zpr:focus-visible:-outline-offset-2 zpr:focus-visible:outline-accent"
      >
        <ChapterDashes upright starts={chapterStarts} />
        <span
          ref={thumbRef}
          className="zpr:absolute zpr:end-0.5 zpr:top-0 zpr:h-(--zpr-thumb) zpr:w-1 zpr:translate-y-[calc(var(--zpr-at)*(100cqh-100%))] zpr:rounded-full zpr:bg-(--zpr-text-muted) zpr:transition-[width] zpr:duration-100 zpr:group-hover:w-2 zpr:group-data-dragging:w-2 zpr:group-data-dragging:bg-accent zpr:motion-reduce:transition-none"
        />
      </ProgressLine>
      {lowest !== null && chapter && (
        <div
          aria-hidden="true"
          style={{ top: `min(var(--zpr-at) * 100%, ${lowest})` }}
          className="zpr:pointer-events-none zpr:absolute zpr:end-full zpr:me-2 zpr:w-max zpr:max-w-64 zpr:translate-y-[calc(var(--zpr-at)*-100%)] zpr:truncate zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:px-3 zpr:py-2 zpr:text-sm zpr:text-foreground zpr:shadow-md"
        >
          {chapter}
        </div>
      )}
    </div>
  );
}
