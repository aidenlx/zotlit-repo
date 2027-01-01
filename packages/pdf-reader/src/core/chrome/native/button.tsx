/** @jsxImportSource preact */
import type { JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

/** The button of Obsidian with a word on it. */
export function Button(props: {
  readonly label: string;
  readonly part: string;
  readonly icon?: string;
  readonly onClick: (button: HTMLButtonElement) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      data-zpr-part={props.part}
      onClick={(event) => props.onClick(event.currentTarget)}
      className="zpr:shrink-0 zpr:gap-1 zpr:finger:min-h-11 zpr:finger:min-w-11"
    >
      {props.icon !== undefined && <Icon name={props.icon} />}
      {props.label}
    </button>
  );
}
