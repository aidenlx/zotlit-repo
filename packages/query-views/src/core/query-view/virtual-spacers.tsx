import type { CSSProperties } from "react";

import { cn, lazyClasses } from "@zotlit/plugin-kernel/tw.ts";

export const LIST_GHOST = lazyClasses(() =>
  cn("zt-query-list-ghost zt:bg-repeat-y"),
);

export const TABLE_GHOST = lazyClasses(() =>
  cn("zt-query-table-ghost zt:bg-repeat-y"),
);

export function ListSpacer({ height }: { height: number }) {
  return (
    <li
      aria-hidden="true"
      className="zt:h-(--zt-virtual-gap) zt:list-none"
      style={{ "--zt-virtual-gap": `${height}px` } as CSSProperties}
      data-query-spacer=""
    />
  );
}

export function TableSpacer({
  height,
  columns,
}: {
  height: number;
  columns: number;
}) {
  return (
    <tbody aria-hidden="true" data-query-spacer="">
      <tr>
        <td
          colSpan={columns + 2}
          className="zt:h-(--zt-virtual-gap) zt:p-0"
          style={{ "--zt-virtual-gap": `${height}px` } as CSSProperties}
        />
      </tr>
    </tbody>
  );
}
