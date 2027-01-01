/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import type { ProgressStep } from "@zotlit/ui/progress-line/model.ts";

import { useShownPage } from "./page-number.tsx";

import { useChrome } from "#/core/chrome/model.ts";

export function usePageSlider(): {
  readonly lineRef: RefObject<HTMLDivElement | null>;
  readonly slider: {
    readonly "aria-label": string;
    readonly value: number;
    readonly max: number;
    readonly valueText: string;
    readonly onStep: (step: ProgressStep) => void;
  };
} {
  const { host, actions, progress: progressAtom } = useChrome();
  const progress = useAtomValue(progressAtom);
  const { page, pageIndex, pageCount } = useShownPage();
  const lineRef = useRef<HTMLDivElement>(null);
  const measured = progress !== null;
  useLayoutEffect(() => {
    if (measured && lineRef.current)
      return actions.bindProgressVariable(lineRef.current);
  }, [actions, measured]);
  const chapter = progress?.chapter ?? null;
  const pageName = host.t("pdf_reader_page", { page });
  return {
    lineRef,
    slider: {
      "aria-label": host.t("pdf_reader_progress"),
      value: pageIndex + 1,
      max: pageCount,
      valueText:
        chapter === null
          ? pageName
          : host.t("pdf_reader_page_and_chapter", { page, chapter }),
      onStep: (step) => {
        if (step === "first" || step === "last")
          actions.slideTo(step === "first" ? 0 : 1);
        else actions.stepPage(step);
      },
    },
  };
}

export function ChapterDashes(props: {
  readonly upright?: boolean;
  readonly starts: readonly number[];
}): JSX.Element {
  const { upright = false, starts } = props;
  return (
    <>
      {starts.map((start, index) => (
        <span
          key={index}
          data-upright={upright ? "" : undefined}
          style={{ [upright ? "top" : "insetInlineStart"]: `${start * 100}%` }}
          className="zpr:absolute zpr:not-data-upright:inset-y-0 zpr:not-data-upright:w-0.5 zpr:not-data-upright:bg-bar zpr:data-upright:end-0.5 zpr:data-upright:h-0.5 zpr:data-upright:w-1.5 zpr:data-upright:rounded-full zpr:data-upright:bg-(--zpr-text-muted) zpr:data-upright:opacity-60"
        />
      ))}
    </>
  );
}
