/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";
import { useState } from "preact/hooks";

import { ProgressLine } from "@zotlit/ui/progress-line.ts";

import { LineBack } from "./back-chip.tsx";
import { PageNumber, useShownPage } from "./page-number.tsx";
import { ChapterDashes, usePageSlider } from "./page-slider.tsx";

import { useChrome } from "#/core/chrome/model.ts";

export function FootLine({
  thin = false,
}: {
  readonly thin?: boolean;
}): JSX.Element | null {
  const { progress: progressAtom, actions } = useChrome();
  const progress = useAtomValue(progressAtom);
  const { page } = useShownPage();
  const { lineRef, slider } = usePageSlider();
  const [held, setHeld] = useState(false);
  if (!progress) return null;
  return (
    <div
      data-zpr-part="foot-line"
      className="zpr:relative zpr:flex zpr:h-(--zpr-foot-height) zpr:items-stretch zpr:ps-1 zpr:pe-4 zpr:keyboard:invisible"
    >
      <PageNumber className="zpr:min-w-11 zpr:px-2">{page}</PageNumber>
      <div
        ref={lineRef}
        className="zpr:relative zpr:flex zpr:min-w-0 zpr:flex-1"
      >
        <ProgressLine
          {...slider}
          data-zpr-part="foot-slider"
          orientation="horizontal"
          onSlide={(at, gesture) => {
            if (thin && gesture === "tap")
              actions.send({ type: "touch-thin-line" });
            else actions.slideTo(at);
          }}
          onHeldChange={setHeld}
          className="zpr:group zpr:@container/foot-line zpr:relative zpr:flex-1 zpr:[--no-tooltip:true] zpr:focus-visible:outline-2 zpr:focus-visible:-outline-offset-2 zpr:focus-visible:outline-accent"
        >
          <span className="zpr:absolute zpr:inset-x-0 zpr:top-1/2 zpr:h-[3px] zpr:-translate-y-1/2 zpr:overflow-hidden zpr:rounded-full zpr:bg-border zpr:transition-[height] zpr:duration-100 zpr:group-data-dragging:h-2 zpr:motion-reduce:transition-none">
            <span className="zpr:absolute zpr:inset-0 zpr:origin-left zpr:scale-x-(--zpr-at) zpr:bg-(--zpr-text-muted) zpr:will-change-transform zpr:group-data-dragging:bg-accent zpr:rtl:origin-right" />
            {held && <ChapterDashes starts={progress.chapterStarts} />}
          </span>
          <span className="zpr:absolute zpr:start-0 zpr:top-1/2 zpr:size-2.5 zpr:translate-x-[calc(var(--zpr-at)*(100cqw-100%))] zpr:-translate-y-1/2 zpr:rounded-full zpr:bg-(--zpr-text-muted) zpr:transition-[scale] zpr:duration-100 zpr:will-change-transform zpr:group-data-dragging:scale-200 zpr:group-data-dragging:bg-accent zpr:motion-reduce:transition-none zpr:rtl:translate-x-[calc(var(--zpr-at)*(100%-100cqw))]" />
        </ProgressLine>
        {held && progress.chapter && (
          <div
            aria-hidden="true"
            className="zpr:pointer-events-none zpr:absolute zpr:inset-x-0 zpr:bottom-full zpr:mb-3.5 zpr:flex"
          >
            <span className="zpr:grow-(--zpr-at)" />
            <span className="zpr:max-w-full zpr:truncate zpr:rounded-md zpr:border zpr:border-border zpr:bg-pop zpr:px-3 zpr:py-2 zpr:text-sm zpr:text-foreground zpr:shadow-md">
              {progress.chapter}
            </span>
            <span className="zpr:grow-[calc(1-var(--zpr-at))]" />
          </div>
        )}
      </div>
      <LineBack />
    </div>
  );
}
