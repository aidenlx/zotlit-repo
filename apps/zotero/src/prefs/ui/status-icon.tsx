import { cva } from "class-variance-authority";

import type { IconName } from "./icon.tsx";
import { Icon } from "./icon.tsx";

export type StatusTone = "ok" | "idle" | "warning" | "error";

const ICONS = {
  ok: "success",
  idle: "clock",
  warning: "warning",
  error: "error",
} as const satisfies Record<StatusTone, IconName>;

const color = cva("", {
  variants: {
    tone: {
      ok: "zt:text-success",
      idle: "zt:text-muted-foreground",
      warning: "zt:text-warning",
      error: "zt:text-destructive",
    },
  },
});

export function StatusIcon({ tone }: { tone: StatusTone }) {
  return (
    <span className={color({ tone })}>
      <Icon name={ICONS[tone]} className="zt:size-5" />
    </span>
  );
}
