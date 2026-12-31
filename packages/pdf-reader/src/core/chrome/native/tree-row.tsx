/** @jsxImportSource preact */
import { cx } from "class-variance-authority";
import type { JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

/** A row of a tree, as the outline of Obsidian draws it. The rows of a tree stand flat, one after the other. */
export function TreeRow(props: {
  readonly index: number;
  readonly part: string;
  readonly level: number;
  /** `null`: nothing is under it. */
  readonly open: boolean | null;
  readonly current: boolean;
  /** The one row that the Tab key reaches. */
  readonly reached: boolean;
  readonly title: string;
  readonly bold: boolean;
  readonly italic: boolean;
  /** The parts of the title that a search found. */
  readonly hits: readonly (readonly [start: number, end: number])[];
  readonly end: string | null;
  readonly onPress: () => void;
  /** With none, the row does not fold. */
  readonly onFold: (() => void) | undefined;
  readonly onContextMenu: (event: MouseEvent) => void;
}): JSX.Element {
  const { level, open, current, title, hits, onFold } = props;
  return (
    <div
      role="treeitem"
      aria-level={level + 1}
      aria-expanded={open ?? undefined}
      aria-selected={current}
      tabIndex={props.reached ? 0 : -1}
      data-index={props.index}
      data-zpr-part={props.part}
      data-active={current ? "" : undefined}
      style={{
        paddingInlineStart: `calc(var(--size-4-6) + ${level} * var(--size-4-4))`,
      }}
      className={cx(
        "tree-item-self is-clickable zpr:finger:min-h-11 zpr:finger:items-center",
        open !== null && "mod-collapsible",
        current && "is-active",
      )}
      onClick={props.onPress}
      onContextMenu={props.onContextMenu}
    >
      {onFold && (
        <div
          data-zpr-part="fold"
          className={cx(
            "tree-item-icon collapse-icon",
            !open && "is-collapsed",
          )}
          onClick={(event) => {
            event.stopPropagation();
            onFold();
          }}
        >
          <Icon name="right-triangle" />
        </div>
      )}
      <div
        className={cx(
          "tree-item-inner",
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
        <div className="tree-item-flair-outer">
          <span className="tree-item-flair">{props.end}</span>
        </div>
      )}
    </div>
  );
}
