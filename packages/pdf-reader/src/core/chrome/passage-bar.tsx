/** @jsxImportSource preact */
import type { PassageNotice } from "#/core/subpath/passage.ts";
import type { ReaderStringKey } from "#/generated/strings.ts";
import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";

import type { UnresolvableReason } from "@zotlit/pdf-structure";

import { Icon } from "./controls.tsx";
import { Button } from "./native/button.tsx";
import { IconButton } from "./native/icon-button.tsx";

import { pageText, useChrome } from "#/core/chrome/model.ts";
import { isSmall } from "#/core/shell/state.ts";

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
  const { host, actions, passage, shell, barPlace } = useChrome();
  const state = useAtomValue(shell);
  const isOverTools =
    useAtomValue(barPlace).edge === "bottom" && state.tool !== "off";
  const words = useAtomValue(passage);
  const notice = state.passage === "none" ? null : words;
  const small = isSmall(state);
  return (
    <div
      role="status"
      data-small={small ? "" : undefined}
      data-over-tools={!small && isOverTools ? "" : undefined}
      className="zpr:pointer-events-none zpr:absolute zpr:inset-x-0 zpr:bottom-0 zpr:z-20 zpr:flex zpr:justify-center zpr:not-data-small:mb-[calc(var(--zpr-lower-room,0px)+var(--zpr-foot-room,0px))] zpr:not-data-small:px-16 zpr:not-data-small:py-3 zpr:data-over-tools:pb-15 zpr:finger:data-over-tools:pb-18"
    >
      {notice && (
        <div
          data-zpr-part="passage-bar"
          data-kind={notice.kind}
          data-reason={
            notice.kind === "unresolvable" ? notice.reason : undefined
          }
          data-small={small ? "" : undefined}
          className="zpr:pointer-events-auto zpr:flex zpr:max-w-full zpr:items-center zpr:gap-1 zpr:border-border zpr:text-sm zpr:text-foreground zpr:data-small:min-h-(--zpr-bar-height) zpr:data-small:w-full zpr:data-small:border-t zpr:data-small:bg-bar zpr:data-small:ps-3 zpr:data-small:pe-1 zpr:data-small:pb-(--zpr-lower-room,0px) zpr:data-small:portrait:pb-[max(var(--zpr-lower-room,0px),var(--zotlit-keyboard-button-height,0px))] zpr:data-small:landscape:pe-[max(--spacing(1),var(--zotlit-keyboard-button-width,0px))] zpr:not-data-small:rounded-md zpr:not-data-small:border zpr:not-data-small:bg-pop zpr:not-data-small:py-1 zpr:not-data-small:ps-3 zpr:not-data-small:pe-1 zpr:not-data-small:shadow-md"
        >
          {notice.kind === "searching" && (
            <span className="zpr:me-1 zpr:inline-flex zpr:shrink-0 zpr:animate-spin zpr:text-muted">
              <Icon name="lucide-loader" />
            </span>
          )}
          <span className="zpr:me-1 zpr:min-w-0 zpr:max-w-prose zpr:flex-1 zpr:py-1">
            <NoticeText notice={notice} />
          </span>
          {notice.kind === "ambiguous" && <PlaceSteps {...notice} />}
          {notice.kind === "unresolvable" &&
            notice.reason === "text-removed" && (
              <Button
                part="passage-search"
                label={host.t("pdf_reader_search_these_words")}
                onClick={() => actions.searchFor(notice.linkedWords)}
              />
            )}
          <IconButton
            icon="lucide-x"
            part="passage-close"
            label={host.t(
              notice.kind === "searching"
                ? "pdf_reader_passage_cancel"
                : "pdf_reader_passage_close",
            )}
            onClick={() => actions.send({ type: "close-passage" })}
          />
        </div>
      )}
    </div>
  );
}
