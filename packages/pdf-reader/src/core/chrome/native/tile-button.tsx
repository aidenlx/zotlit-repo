/** @jsxImportSource preact */
import { cx } from "class-variance-authority";
import type { JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

export function TileButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly popup?: "menu";
  readonly pressed?: boolean;
  readonly markColor?: string;
  readonly onClick: (button: HTMLButtonElement) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      data-zpr-part={props.part}
      aria-haspopup={props.popup}
      aria-pressed={props.pressed}
      onClick={(event) => props.onClick(event.currentTarget)}
      className={cx(
        "clickable-icon zpr-tile zpr:h-full zpr:min-w-0 zpr:flex-1 zpr:flex-col zpr:select-none",
        props.pressed && "is-active",
      )}
    >
      <span className="zpr:relative zpr:inline-flex">
        <Icon name={props.icon} />
        {props.markColor && (
          <span
            style={{ "--zpr-swatch": props.markColor }}
            className="zpr:absolute zpr:inset-x-0 zpr:top-full zpr:h-0.75 zpr:rounded-full zpr:bg-(--zpr-swatch)"
          />
        )}
      </span>
      <span className="zpr:max-w-full zpr:truncate zpr:text-xs zpr:leading-tight">
        {props.label}
      </span>
    </button>
  );
}
