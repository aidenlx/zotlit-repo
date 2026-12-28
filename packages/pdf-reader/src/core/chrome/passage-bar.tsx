/** @jsxImportSource preact */
import type { PassageNotice } from "#/core/subpath/passage.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";

import type { UnresolvableReason } from "@zotlit/pdf-structure";

import { Icon, IconButton } from "./controls.tsx";

import { pageText, useChrome } from "#/core/chrome/model.ts";

const REASONS: Readonly<Record<UnresolvableReason, ReaderStringKey>> = {
  "scanned-no-text": "pdf_reader_passage_no_text",
  "broken-cmap": "pdf_reader_passage_broken_text",
  "text-removed": "pdf_reader_passage_not_found",
  "page-failed": "pdf_reader_passage_page_failed",
};

function NoticeText(props: { readonly notice: PassageNotice }): JSX.Element {
  const { host, state, labels: labelsAtom } = useChrome();
  const { showPageLabels } = useAtomValue(state);
  const labels = useAtomValue(labelsAtom);
  const { notice } = props;
  const page = (pageIndex: number) =>
    pageText(labels, showPageLabels, pageIndex);
  switch (notice.kind) {
    case "searching":
      return <>{host.t("pdf_reader_passage_searching")}</>;
    case "cancelled":
      return (
        <>
          {host.t(
            notice.pastEnd
              ? "pdf_reader_passage_cancelled_past_end"
              : "pdf_reader_passage_cancelled",
          )}
        </>
      );
    case "moved":
      return (
        <>
          {host.t("pdf_reader_passage_moved", {
            page: page(notice.pageIndex),
            linked: page(notice.linkedPageIndex),
          })}
        </>
      );
    case "changed":
      return <>{host.t("pdf_reader_passage_changed")}</>;
    case "text-around-changed":
      return <>{host.t("pdf_reader_passage_text_around_changed")}</>;
    case "ambiguous":
      return (
        <>{host.t("pdf_reader_passage_ambiguous", { total: notice.total })}</>
      );
    case "unresolvable":
      return <>{host.t(REASONS[notice.reason])}</>;
    case "past-end":
      return (
        <>
          {host.t("pdf_reader_passage_past_end", {
            page: notice.linkedPageIndex + 1,
            count: notice.pageCount,
          })}
        </>
      );
  }
}

function PlaceSteps(props: {
  readonly current: number;
  readonly total: number;
}): JSX.Element {
  const { host, actions } = useChrome();
  const { current, total } = props;
  return (
    <>
      <span
        data-zpr-part="passage-count"
        className="zpr:shrink-0 zpr:tabular-nums zpr:text-muted"
      >
        {host.t("pdf_reader_passage_count", { current: current + 1, total })}
      </span>
      <IconButton
        icon="lucide-arrow-up"
        part="passage-previous"
        label={host.t("pdf_reader_passage_previous")}
        onClick={() => actions.stepPassage(-1)}
      />
      <IconButton
        icon="lucide-arrow-down"
        part="passage-next"
        label={host.t("pdf_reader_passage_next")}
        onClick={() => actions.stepPassage(1)}
      />
    </>
  );
}

export function PassageBar(): JSX.Element {
  const { host, actions, passage } = useChrome();
  const notice = useAtomValue(passage);
  return (
    // To stay clear of the round keyboard button, the bar moves up in a narrow pane and left in a low one.
    <div
      role="status"
      className="zpr:pointer-events-none zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-10 zpr:mb-(--zotlit-covered-bottom,0px) zpr:flex zpr:justify-center zpr:p-3 zpr:portrait:pb-[max(--spacing(3),var(--zotlit-keyboard-button-height,0px))] zpr:landscape:pr-[max(--spacing(3),var(--zotlit-keyboard-button-width,0px))]"
    >
      {notice && (
        <div
          data-zpr-part="passage-bar"
          data-kind={notice.kind}
          data-reason={
            notice.kind === "unresolvable" ? notice.reason : undefined
          }
          className="zpr:pointer-events-auto zpr:flex zpr:max-w-full zpr:items-center zpr:gap-1 zpr:rounded-md zpr:border zpr:border-border zpr:bg-surface zpr:py-1 zpr:ps-3 zpr:pe-1 zpr:text-sm zpr:text-foreground zpr:shadow-md"
        >
          {notice.kind === "searching" && (
            <span className="zpr:me-1 zpr:inline-flex zpr:shrink-0 zpr:animate-spin zpr:text-muted">
              <Icon name="lucide-loader" />
            </span>
          )}
          <span className="zpr:me-1 zpr:min-w-0 zpr:max-w-prose zpr:py-1">
            <NoticeText notice={notice} />
          </span>
          {notice.kind === "ambiguous" && <PlaceSteps {...notice} />}
          <IconButton
            icon="lucide-x"
            part="passage-close"
            label={host.t(
              notice.kind === "searching"
                ? "pdf_reader_passage_cancel"
                : "pdf_reader_passage_close",
            )}
            onClick={() => actions.closePassageNotice()}
          />
        </div>
      )}
    </div>
  );
}
