/** @jsxImportSource preact */
import { cx } from "class-variance-authority";
import type { ComponentProps, JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

interface ToolButtonProps extends Omit<ComponentProps<"button">, "icon"> {
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly blockedReason?: string | null;
  readonly disabled?: boolean;
  readonly isActive?: boolean;
  readonly className?: string;
}

export function ToolButton(props: ToolButtonProps): JSX.Element {
  const {
    icon,
    label,
    part,
    blockedReason = null,
    disabled = false,
    isActive = false,
    className,
    ...rest
  } = props;
  return (
    <button
      type="button"
      data-zpr-part={part}
      aria-label={label}
      aria-description={blockedReason ?? undefined}
      {...rest}
      aria-disabled={disabled || blockedReason !== null}
      className={cx(
        "clickable-icon zpr:min-h-8 zpr:min-w-8 zpr:shrink-0 zpr:select-none zpr:finger:min-h-11 zpr:finger:min-w-11",
        isActive && "is-active",
        className,
      )}
    >
      <Icon name={icon} />
    </button>
  );
}
