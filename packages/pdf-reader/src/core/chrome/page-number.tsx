/** @jsxImportSource preact */
import type { PageTexts } from "#/core/shell/page-entry.ts";
import { useAtomValue } from "@effect/atom-react";
import { cx } from "class-variance-authority";
import type { ComponentChildren, JSX } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { PagePanel } from "./page-panel.tsx";
import { overBar } from "./panel-place.ts";
import { closePanel, openPopover } from "./panel.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { pageTexts } from "#/core/shell/page-entry.ts";
import { isSmall } from "#/core/shell/state.ts";

export interface ShownPage extends PageTexts {
  readonly pageIndex: number;
  readonly pageCount: number;
}

export function useShownPage(): ShownPage {
  const { state, labels: labelsAtom } = useChrome();
  const { pageIndex, pageCount, showPageLabels } = useAtomValue(state);
  const labels = useAtomValue(labelsAtom);
  const texts = pageTexts(pageIndex, { labels, showPageLabels });
  return { ...texts, pageIndex, pageCount };
}

export function PageNumber(props: {
  readonly children: ComponentChildren;
  readonly className?: string;
}): JSX.Element {
  const model = useChrome();
  const { host, actions } = model;
  const state = useAtomValue(model.shell);
  const { page, pageCount } = useShownPage();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const opens = state.panel === "pages" && !isSmall(state);
  useLayoutEffect(() => {
    const owner = buttonRef.current;
    if (!opens || !owner) return;
    const { touchScreen } = host.platform;
    const popover = openPopover(model, {
      owner,
      part: "page-panel",
      label: host.t("pdf_reader_go_to_page"),
      // The place that the host chooses is clear of the keyboard of a touch screen.
      ...(!touchScreen && { place: overBar }),
      onEscape: () => actions.focusPaper(),
      content: <PagePanel fieldRef={fieldRef} />,
    });
    // On a touch screen the focus would open the keyboard over the panel.
    if (!touchScreen) fieldRef.current?.focus();
    return () => popover[Symbol.dispose]();
  }, [actions, host, model, opens]);
  return (
    <button
      ref={buttonRef}
      type="button"
      data-zpr-control=""
      data-zpr-part="page-number"
      aria-label={host.t("pdf_reader_page_of", { page, total: pageCount })}
      aria-haspopup="dialog"
      aria-expanded={opens}
      onClick={() =>
        opens ? closePanel(model) : actions.send({ type: "open-pages" })
      }
      className={cx(
        "zpr:flex zpr:shrink-0 zpr:items-center zpr:justify-center zpr:rounded-sm zpr:text-sm zpr:whitespace-nowrap zpr:text-muted zpr:tabular-nums zpr:cursor-(--cursor,default) zpr:hover:bg-hover zpr:hover:text-foreground zpr:aria-expanded:text-foreground zpr:focus-visible:outline-2 zpr:focus-visible:outline-accent",
        props.className,
      )}
    >
      {props.children}
    </button>
  );
}
