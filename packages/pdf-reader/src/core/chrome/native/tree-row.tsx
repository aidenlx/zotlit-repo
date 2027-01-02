/** @jsxImportSource preact */
import type { ContentsRow } from "#/core/shell/contents-rows.ts";
import { cx } from "class-variance-authority";
import type { JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

export function TreeRow(props: {
  readonly index: number;
  readonly part: string;
  readonly level: number;
  readonly fold: ContentsRow["fold"];
  readonly current: boolean;
  readonly tabStop: boolean;
  readonly title: string;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly hits: readonly (readonly [start: number, end: number])[];
  readonly end: string | null;
  readonly onPress: () => void;
  readonly onFold: (() => void) | undefined;
  readonly onContextMenu: (event: MouseEvent) => void;
}): JSX.Element {
  const { level, fold, current, title, hits, onFold } = props;
  const isParent = fold !== "none";
  const isFolded = fold === "folded";
  return (
    <div
      role="treeitem"
      aria-level={level + 1}
      aria-expanded={isParent ? !isFolded : undefined}
      aria-selected={current}
      tabIndex={props.tabStop ? 0 : -1}
      data-index={props.index}
      data-zpr-part={props.part}
      data-active={current ? "" : undefined}
      style={{
        paddingInlineStart: `calc(var(--size-4-6) + ${level} * var(--size-4-4))`,
      }}
      className={cx(
        "tree-item-self is-clickable zpr:finger:min-h-11",
        isParent && "mod-collapsible",
        current && "is-active",
      )}
      onClick={props.onPress}
      onContextMenu={props.onContextMenu}
    >
      {onFold && (
        <>
          <div
            className={cx(
              "tree-item-icon collapse-icon zpr:finger:self-center",
              isFolded && "is-collapsed",
            )}
          >
            <Icon name="right-triangle" />
          </div>
          <div
            data-zpr-part="fold"
            style={{ insetInlineStart: `calc(${level} * var(--size-4-4))` }}
            className="zpr:absolute zpr:inset-y-0 zpr:w-6 zpr:finger:-ms-2 zpr:finger:w-11"
            onClick={(event) => {
              event.stopPropagation();
              onFold();
            }}
          />
        </>
      )}
      <div
        className={cx(
          "tree-item-inner zpr:finger:self-center",
          props.bold && "zpr:font-bold",
          props.italic && "zpr:italic",
        )}
      >
        {hits.flatMap(([start, end], i) => [
          title.slice(hits[i - 1]?.[1] ?? 0, start),
          <span key={start} className="suggestion-highlight">
            {title.slice(start, end)}
          </span>,
        ])}
        {title.slice(hits.at(-1)?.[1] ?? 0)}
      </div>
      {props.end !== null && (
        <div className="tree-item-flair-outer zpr:finger:self-center">
          <span className="tree-item-flair">{props.end}</span>
        </div>
      )}
    </div>
  );
}
