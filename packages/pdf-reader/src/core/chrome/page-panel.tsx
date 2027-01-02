/** @jsxImportSource preact */
import { useAtomValue } from "@effect/atom-react";
import { cx } from "class-variance-authority";
import type { JSX, RefObject } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";

import { Button } from "./native/button.tsx";
import { IconButton } from "./native/icon-button.tsx";
import { TextField } from "./native/text-field.tsx";
import { useShownPage } from "./page-number.tsx";
import { closePanel } from "./panel.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { pageIndexOf } from "#/core/shell/page-entry.ts";

interface PageEntry {
  readonly typed: boolean;
  readonly missing: string | null;
  readonly go: () => void;
  readonly step: (direction: "next" | "previous") => void;
  readonly field: JSX.Element;
}

function usePageEntry(fieldRef: RefObject<HTMLInputElement | null>): PageEntry {
  const { host, actions, state, labels: labelsAtom } = useChrome();
  const { showPageLabels } = useAtomValue(state);
  const labels = useAtomValue(labelsAtom);
  const { page, pageIndex: from, pageCount } = useShownPage();
  const [typed, setTyped] = useState<string | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const shown = showPageLabels ? labels : null;
  const type = (text: string | null) => {
    setTyped(text);
    setMissing(null);
  };
  const go = () => {
    const pageIndex =
      typed === null
        ? from
        : pageIndexOf(typed, { labels: shown, pageCount, from });
    if (pageIndex === null) {
      setMissing(typed?.trim() || null);
      fieldRef.current?.select();
      return;
    }
    actions.focusPaper();
    actions.send({ type: "use-result" });
    if (typed !== null) actions.goToPage(pageIndex, "page");
  };
  return {
    typed: typed !== null,
    missing,
    go,
    step: (direction) => {
      type(null);
      actions.stepPage(direction);
    },
    field: (
      <TextField
        inputRef={fieldRef}
        part="page-field"
        label={host.t("pdf_reader_page_number")}
        inputMode={
          shown?.some((label) => !/^\d*$/.test(label)) ? "text" : "numeric"
        }
        invalid={missing !== null}
        value={typed ?? page}
        onChange={type}
        onEnter={go}
      />
    ),
  };
}

function PageLink(): JSX.Element | null {
  const { host, actions } = useChrome();
  const { pageIndex } = useShownPage();
  if (host.link(`#page=${pageIndex + 1}`, "") === null) return null;
  return (
    <IconButton
      icon="lucide-link"
      part="page-link"
      label={host.t("pdf_reader_page_link")}
      popup="menu"
      onClick={(button) =>
        actions.showMenu({ kind: "thumbnail", pageIndex }, button)
      }
    />
  );
}

function PageFacts(props: { readonly className: string }): JSX.Element {
  const { host, progress } = useChrome();
  const chapter = useAtomValue(progress)?.chapter ?? null;
  const { other } = useShownPage();
  return (
    <div className={props.className}>
      {other && (
        <span data-number="">
          {other.kind === "printed"
            ? host.t("pdf_reader_page_printed", { page: other.page })
            : host.t("pdf_reader_page_in_file", { page: other.page })}
        </span>
      )}
      {chapter && <span>{chapter}</span>}
    </div>
  );
}

function Missing(props: {
  readonly page: string | null;
  readonly className?: string;
}): JSX.Element {
  const { host } = useChrome();
  return (
    <div
      role="status"
      data-zpr-part="page-missing"
      className={cx(
        "zpr:text-sm zpr:text-foreground zpr:empty:hidden",
        props.className,
      )}
    >
      {props.page !== null &&
        host.t("pdf_reader_page_missing", { page: props.page })}
    </div>
  );
}

function Go(props: { readonly go: () => void }): JSX.Element {
  const { host } = useChrome();
  return (
    <Button
      label={host.t("pdf_reader_go")}
      part="page-go"
      onClick={() => props.go()}
    />
  );
}

export function PagePanel(props: {
  readonly fieldRef: RefObject<HTMLInputElement | null>;
}): JSX.Element {
  const { host } = useChrome();
  const { pageIndex, pageCount } = useShownPage();
  const { field, typed, missing, go, step } = usePageEntry(props.fieldRef);
  return (
    <div className="zpr:flex zpr:flex-col zpr:gap-2 zpr:px-4 zpr:pt-1 zpr:pb-3">
      <div className="zpr:flex zpr:items-center zpr:gap-1">
        <IconButton
          icon="lucide-chevron-up"
          part="page-previous"
          label={host.t("pdf_reader_previous_page")}
          disabled={pageIndex === 0}
          onClick={() => step("previous")}
        />
        <IconButton
          icon="lucide-chevron-down"
          part="page-next"
          label={host.t("pdf_reader_next_page")}
          disabled={pageIndex === pageCount - 1}
          onClick={() => step("next")}
        />
        {field}
        <span className="zpr:text-sm zpr:whitespace-nowrap zpr:text-muted zpr:tabular-nums">
          {host.t("pdf_reader_page_count", { total: pageCount })}
        </span>
        <div className="zpr:flex-1" />
        {/* The keyboard of a touch screen can go away before its Enter. */}
        {typed && host.platform.touchScreen ? <Go go={go} /> : <PageLink />}
      </div>
      <Missing page={missing} />
      {missing === null && (
        <PageFacts className="zpr:flex zpr:flex-col zpr:gap-1 zpr:text-sm zpr:text-muted" />
      )}
    </div>
  );
}

/** The number pad of an iPhone has no Enter, so Go stands beside the field. */
export function PageRow(): JSX.Element {
  const model = useChrome();
  const { host, actions } = model;
  const { pageCount } = useShownPage();
  const rowRef = useRef<HTMLDivElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const { field, missing, go } = usePageEntry(fieldRef);
  useLayoutEffect(() => {
    const row = rowRef.current;
    fieldRef.current?.focus({ preventScroll: true });
    return () => {
      if (row?.contains(row.ownerDocument.activeElement)) actions.focusPaper();
    };
  }, [actions]);
  return (
    <div
      ref={rowRef}
      data-zpr-part="page-row"
      className="zpr:@container/page-row zpr:relative zpr:flex zpr:h-full zpr:min-w-0 zpr:flex-1 zpr:items-center zpr:gap-1 zpr:ps-2"
    >
      {field}
      <div className="zpr:flex zpr:min-w-0 zpr:flex-1 zpr:items-center">
        <Missing
          page={missing}
          className="zpr:@max-xs/page-row:absolute zpr:@max-xs/page-row:-inset-x-1 zpr:@max-xs/page-row:bottom-full zpr:@max-xs/page-row:border-t zpr:@max-xs/page-row:border-border zpr:@max-xs/page-row:bg-bar zpr:@max-xs/page-row:px-3 zpr:@max-xs/page-row:py-1"
        />
        {missing === null && (
          // What does not fit after the empty first item goes to a line out of sight, so no number is cut.
          <div className="zpr:flex zpr:h-5 zpr:min-w-0 zpr:flex-1 zpr:flex-wrap zpr:overflow-hidden zpr:text-sm zpr:leading-5 zpr:text-muted zpr:before:h-5 zpr:before:content-['']">
            <span className="zpr:shrink-0 zpr:whitespace-nowrap zpr:tabular-nums">
              {host.t("pdf_reader_page_count", { total: pageCount })}
            </span>
            <PageFacts className="zpr:flex zpr:h-5 zpr:min-w-0 zpr:flex-1 zpr:flex-wrap zpr:gap-x-3 zpr:overflow-hidden zpr:before:h-5 zpr:before:content-[''] zpr:*:shrink-0 zpr:*:whitespace-nowrap zpr:*:not-data-number:max-w-[calc(100%-12px)] zpr:*:not-data-number:truncate" />
          </div>
        )}
      </div>
      {missing === null && (
        <div className="zpr:contents zpr:@max-[15rem]/page-row:hidden">
          <PageLink />
        </div>
      )}
      <Go go={go} />
      <IconButton
        icon="lucide-x"
        part="page-close"
        label={host.t("pdf_reader_close")}
        onClick={() => {
          actions.focusPaper();
          closePanel(model);
        }}
      />
    </div>
  );
}
