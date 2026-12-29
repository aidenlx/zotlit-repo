import { cva } from "class-variance-authority";
import type { ComponentChildren } from "preact";

import type { StatusTone } from "./status-icon.tsx";
import { StatusIcon } from "./status-icon.tsx";

const row = cva(
  "zt:grid zt:grid-cols-[20px_minmax(0,1fr)_auto] zt:gap-x-2.5 zt:px-3 zt:py-2.5",
  {
    variants: {
      tone: {
        ok: "",
        idle: "",
        warning: "zt:bg-warning/10",
        error: "zt:bg-destructive/8",
      },
    },
  },
);

export function Row({
  lead,
  trail,
  below,
  tone,
  children,
}: {
  lead?: ComponentChildren;
  trail?: ComponentChildren;
  below?: ComponentChildren;
  tone?: StatusTone;
  children: ComponentChildren;
}) {
  return (
    <div className={row({ tone })}>
      <div className="zt:flex zt:h-6 zt:items-center zt:justify-center">
        {lead}
      </div>
      <div className="zt:min-w-0 zt:pt-0.75">{children}</div>
      <div className="zt:flex zt:min-h-6 zt:items-center">{trail}</div>
      {below !== undefined && (
        <div className="zt:col-span-2 zt:col-start-2 zt:mt-2 zt:min-w-0">
          {below}
        </div>
      )}
    </div>
  );
}

export function StatusRow({
  tone,
  trail,
  quiet = false,
  children,
}: {
  tone: StatusTone;
  trail?: ComponentChildren;
  quiet?: boolean;
  children: ComponentChildren;
}) {
  return (
    <Row tone={tone} lead={<StatusIcon tone={tone} />} trail={trail}>
      <div role="status" aria-live={quiet ? "off" : "polite"}>
        {children}
      </div>
    </Row>
  );
}
