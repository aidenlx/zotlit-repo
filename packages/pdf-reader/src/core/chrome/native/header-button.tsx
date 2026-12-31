/** @jsxImportSource preact */
import { cx } from "class-variance-authority";
import type { JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

/** Beside the arrows of Obsidian in the header of a view, outside the root of the reader. */
export function HeaderButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly expanded: boolean;
  readonly onClick: (button: HTMLButtonElement) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      data-zpr-part={props.part}
      aria-label={props.label}
      aria-expanded={props.expanded}
      onClick={(event) => props.onClick(event.currentTarget)}
      className={cx("clickable-icon", props.expanded && "is-active")}
    >
      <Icon name={props.icon} />
    </button>
  );
}
