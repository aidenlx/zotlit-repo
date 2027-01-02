/** @jsxImportSource preact */
import type { Edge } from "#/core/shell/edge.ts";
import { cx } from "class-variance-authority";
import type { ComponentProps, JSX } from "preact";

import { Icon } from "#/core/chrome/controls.tsx";

const CHEVRON: Readonly<Record<Edge, string>> = {
  top: "lucide-chevron-up",
  bottom: "lucide-chevron-down",
  left: "lucide-chevron-left",
  right: "lucide-chevron-right",
};

interface ToolButtonProps extends Omit<ComponentProps<"button">, "icon"> {
  readonly icon: string;
  readonly label: string;
  readonly part: string;
  readonly blockedReason?: string | null;
  readonly disabled?: boolean;
  readonly isActive?: boolean;
  readonly color?: string | null;
  readonly panelSide?: Edge | null;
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
    color = null,
    panelSide = null,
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
        "clickable-icon zpr:relative zpr:min-h-8 zpr:min-w-8 zpr:shrink-0 zpr:select-none zpr:finger:min-h-11 zpr:finger:min-w-11",
        isActive && "is-active",
        className,
      )}
    >
      <Icon name={icon} />
      {color !== null && (
        <span
          aria-hidden="true"
          style={{ "--zpr-swatch": color }}
          className="zpr:absolute zpr:bottom-0.5 zpr:left-1/2 zpr:h-0.75 zpr:w-4 zpr:-translate-x-1/2 zpr:rounded-full zpr:bg-(--zpr-swatch)"
        />
      )}
      {panelSide && (
        <span
          aria-hidden="true"
          className="zpr:absolute zpr:end-0.5 zpr:top-0.5 zpr:flex zpr:text-muted zpr:[--icon-size:10px]"
        >
          <Icon name={CHEVRON[panelSide]} />
        </span>
      )}
    </button>
  );
}
