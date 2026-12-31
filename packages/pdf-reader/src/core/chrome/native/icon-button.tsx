/** @jsxImportSource preact */
import { cx } from "class-variance-authority";
import type { JSX, Ref } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

export function IconButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly popup?: "menu" | "dialog";
  /** What the button opens is open. */
  readonly expanded?: boolean;
  readonly disabled?: boolean;
  readonly buttonRef?: Ref<HTMLButtonElement>;
  readonly onClick: (button: HTMLButtonElement) => void;
}): JSX.Element {
  const { disabled = false, expanded } = props;
  return (
    <button
      ref={props.buttonRef}
      type="button"
      data-zpr-part={props.part}
      aria-label={props.label}
      aria-haspopup={props.popup}
      aria-expanded={expanded}
      aria-disabled={disabled}
      onClick={(event) => {
        if (!disabled) props.onClick(event.currentTarget);
      }}
      className={cx(
        "clickable-icon zpr:min-h-8 zpr:min-w-8 zpr:shrink-0 zpr:finger:min-h-11 zpr:finger:min-w-11",
        expanded && "is-active",
      )}
    >
      <Icon name={props.icon} />
    </button>
  );
}
