import type { ComponentChildren } from "preact";

export function Card({ children }: { children: ComponentChildren }) {
  return (
    <div className="zt:divide-y zt:divide-border zt:overflow-clip zt:rounded-md zt:border zt:border-border zt:bg-card">
      {children}
    </div>
  );
}
