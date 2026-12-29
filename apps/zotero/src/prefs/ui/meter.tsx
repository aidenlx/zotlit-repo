import { cva } from "class-variance-authority";

import type { StatusTone } from "./status-icon.tsx";

const fill = cva("zt:h-full zt:w-(--zt-fill) zt:rounded-full", {
  variants: {
    tone: {
      ok: "zt:bg-meter",
      idle: "zt:bg-muted-foreground",
      warning: "zt:bg-warning",
      error: "zt:bg-destructive",
    },
  },
});

export function Meter({
  value,
  max,
  tone,
  labelledBy,
}: {
  value: number;
  max: number;
  tone: StatusTone;
  labelledBy: string;
}) {
  return (
    <div
      role="meter"
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-labelledby={labelledBy}
      className="zt:h-1.5 zt:overflow-clip zt:rounded-full zt:bg-meter-track"
    >
      <div
        className={fill({ tone })}
        style={{ "--zt-fill": `${Math.min(value / max, 1) * 100}%` }}
      />
    </div>
  );
}
