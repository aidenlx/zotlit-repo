import type { Marked } from "#core/search-view/model.ts";
import type { TitleStyle } from "#core/title-markup.ts";
import type { ReactNode } from "react";
import { Fragment } from "react";

import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import type { Ranges, Segment } from "@zotlit/plugin-kernel/match-snippet.ts";
import { matchSnippet } from "@zotlit/plugin-kernel/match-snippet.ts";

import { drawnMarkup, styledSegments } from "#core/title-markup.ts";
import { PHONE_TAP } from "#obsidian/phone-tap.ts";
import "./row.css";

/** A bare link, button or heading that takes its whole look from utilities: row.css reverts Obsidian's own rules for it. */
export const PLAIN = lazyClasses(() => cn("zt-plain"));

/** outline-none sets the outline style to none, and outline-2 reads that style, so the ring of a keyboard focus sets its style again. */
export const FOCUS = lazyClasses(() =>
  cn(
    "zt:outline-none zt:focus-visible:outline-2 zt:focus-visible:outline-solid zt:focus-visible:-outline-offset-2 zt:focus-visible:outline-(--text-accent)",
  ),
);

export const MARK = lazyClasses(() =>
  cn(
    "zt:rounded-xs zt:bg-(--highlight-background) zt:px-px zt:text-inherit",
    // oxlint-disable-next-line shadcn/no-arbitrary-values -- Mark and MarkText are the system colors of a match under forced colors, which no theme token names.
    "zt:forced-colors:bg-[Mark] zt:forced-colors:text-[MarkText] zt:forced-color-adjust-none",
  ),
);

const whole = (text: string, ranges: Ranges) =>
  matchSnippet(text, ranges, Infinity);

function styled(text: ReactNode, styles: readonly TitleStyle[]): ReactNode {
  return styles.reduceRight<ReactNode>((inner, style) => {
    switch (style) {
      case "nocase":
        return inner;
      case "small-caps":
        return <span className="zt-small-caps">{inner}</span>;
      default: {
        const Tag = style;
        return <Tag>{inner}</Tag>;
      }
    }
  }, text);
}

/** A title shows whole; the text of a hit starts shortly before its first match, so that the match is in its first line. `markup` draws the tags that Zotero draws. */
export function MarkedText({
  marked,
  from = whole,
  markup = false,
}: {
  marked: Marked;
  markup?: boolean;
  from?: (text: string, ranges: Ranges) => readonly Segment[];
}) {
  const drawn = markup ? drawnMarkup(marked) : { ...marked, spans: [] };
  return styledSegments(drawn, from(drawn.text, drawn.ranges)).map(
    ({ runs, marked: match }, at) => {
      const text = runs.map((run, index) => (
        <Fragment key={index}>{styled(run.text, run.styles)}</Fragment>
      ));
      return match ? (
        <mark key={at} className={MARK()}>
          {text}
        </mark>
      ) : (
        <Fragment key={at}>{text}</Fragment>
      );
    },
  );
}

export const USER_TEXT = lazyClasses(() =>
  cn("zt:[overflow-wrap:anywhere] zt:[unicode-bidi:plaintext]"),
);

export const ROW = lazyClasses(() =>
  cn(
    "zt:rounded-(--radius-s) zt:px-(--zt-sv-row) zt:py-(--size-4-1) zt:[.is-phone_&]:py-(--size-4-2)",
  ),
);

export const HIT = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    ROW(),
    "zt:relative zt:grid zt:cursor-(--cursor) zt:grid-cols-[var(--zt-sv-bar)_minmax(0,1fr)_auto] zt:items-baseline zt:gap-x-[calc(var(--zt-sv-step)-var(--zt-sv-bar))] zt:leading-snug zt:text-(--text-normal) zt:no-underline zt:hover:bg-(--background-modifier-hover)",
    PHONE_TAP(),
  ),
);

export const LABEL = lazyClasses(() =>
  cn(
    "zt:col-start-3 zt:row-start-1 zt:self-baseline zt:ps-(--zt-sv-label-gap,0px) zt:text-(length:--font-ui-smaller) zt:leading-snug zt:whitespace-nowrap zt:text-(--text-muted) zt:tabular-nums",
  ),
);

/* oxlint-disable zotlit-css/native-control-layout -- Show more takes its whole look from these utilities; row.css reverts Obsidian's button rules for it. */
const MORE = lazyClasses(() =>
  cn(
    PLAIN(),
    FOCUS(),
    "zt:inline-flex zt:min-h-6 zt:cursor-(--cursor) zt:items-center zt:gap-0.5 zt:self-start zt:rounded-(--radius-s) zt:px-(--zt-sv-row) zt:text-start zt:text-(length:--font-ui-smaller) zt:font-(--font-medium) zt:text-(--text-muted) zt:hover:bg-(--background-modifier-hover) zt:hover:text-(--text-normal) zt:aria-busy:opacity-60 zt:[.is-phone_&]:min-h-(--touch-size-m)",
  ),
);

/* oxlint-enable zotlit-css/native-control-layout */

export function MoreButton({
  reading,
  failed,
  onClick,
  className,
  children,
}: {
  reading: "loading" | "failed" | null;
  failed: string;
  onClick: () => void;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn(MORE(), className)}
      aria-busy={reading === "loading" || undefined}
      data-search-more=""
      onClick={() => {
        if (reading !== "loading") onClick();
      }}
    >
      {reading === "failed" ? (
        <span className="zt:text-error-text">{failed}</span>
      ) : (
        <>
          <Icon name="chevron-down" size={12} />
          {children}
        </>
      )}
    </button>
  );
}
