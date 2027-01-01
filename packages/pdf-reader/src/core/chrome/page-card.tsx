/** @jsxImportSource preact */

import { useAtomValue } from "@effect/atom-react";
import type { JSX } from "preact";

import { PageNumber, useShownPage } from "./page-number.tsx";
import type { ShellPlace } from "./places.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { pageOfAll } from "#/core/shell/page-entry.ts";
import { openThings } from "#/core/shell/state.ts";

const TEXT =
  "zpr:flex zpr:min-h-8 zpr:min-w-8 zpr:items-center zpr:justify-center zpr:px-1.5 zpr:text-sm zpr:whitespace-nowrap zpr:text-muted zpr:tabular-nums";

export function PageCard(props: {
  readonly place: ShellPlace;
}): JSX.Element | null {
  const { kind, state } = props.place;
  const progress = useAtomValue(useChrome().progress);
  const shown = useShownPage();
  if (!progress) return null;
  const text =
    progress.justScrolled && openThings(state).size === 0
      ? pageOfAll(shown, shown.pageCount)
      : shown.page;
  return (
    <div
      data-zpr-part="page-card"
      className="zpr:min-w-9.5 zpr:rounded-md zpr:border zpr:border-border zpr:bg-bar zpr:p-0.5 zpr:shadow-md"
    >
      {kind === "hover" ? (
        <span className={TEXT}>{text}</span>
      ) : (
        <PageNumber className="zpr:min-h-8 zpr:w-full zpr:min-w-8 zpr:px-1.5 zpr:finger:min-h-11">
          {text}
        </PageNumber>
      )}
    </div>
  );
}

export function PageInBar(props: {
  readonly place: ShellPlace;
}): JSX.Element | null {
  const { kind } = props.place;
  const progress = useAtomValue(useChrome().progress);
  const shown = useShownPage();
  if (!progress) return null;
  const text = pageOfAll(shown, shown.pageCount);
  return kind === "hover" ? (
    <span className={TEXT}>{text}</span>
  ) : (
    <PageNumber className="zpr:min-h-8 zpr:min-w-8 zpr:px-2 zpr:finger:min-h-11">
      {text}
    </PageNumber>
  );
}
