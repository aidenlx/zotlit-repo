import type { RowCounts } from "@zotlit/page-store";

export function confirmsAfter(
  rows: RowCounts,
  confirm: () => Promise<void>,
): (budget: number) => Promise<void> {
  let from = { ...rows };
  let first = true;
  return async (budget) => {
    const now = { ...rows };
    const wrote = first || now.written > from.written;
    if (wrote && now.read + now.written - from.read - from.written <= budget)
      return;
    if (wrote) await confirm();
    first = false;
    from = now;
  };
}
