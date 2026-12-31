/** @jsxImportSource preact */
import type { JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

export function IconButton(props: {
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly menu?: boolean;
  readonly onClick: (button: HTMLButtonElement) => void;
}): JSX.Element {
  return (
    <button
      type="button"
      data-zpr-part={props.part}
      aria-label={props.label}
      aria-haspopup={props.menu ? "menu" : undefined}
      onClick={(event) => props.onClick(event.currentTarget)}
      className="clickable-icon zpr:min-h-8 zpr:min-w-8 zpr:shrink-0 zpr:finger:min-h-11 zpr:finger:min-w-11"
    >
      <Icon name={props.icon} />
    </button>
  );
}
