import type { Contributed, Offer } from "#/core/extensions/contribution.ts";
import type { SurfaceKind } from "#/core/types.ts";

export type ListPanel = "thumbnails" | "outline" | `${string}:${string}`;

export const hasListIn = (kind: SurfaceKind): boolean =>
  kind !== "hover" && kind !== "static";

export interface ListTab {
  readonly panel: ListPanel;
  readonly offer: Offer<"sidebar-tab"> | null;
}

export function listTabs(
  contributed: Contributed,
): readonly [ListTab, ...ListTab[]] {
  return [
    { panel: "thumbnails", offer: null },
    { panel: "outline", offer: null },
    ...contributed["sidebar-tab"].map((offer) => ({
      panel: `${offer.extension ?? ""}:${offer.value.id}` as const,
      offer,
    })),
  ];
}

export const openTab = (
  tabs: readonly [ListTab, ...ListTab[]],
  panel: ListPanel,
): ListTab => tabs.find((tab) => tab.panel === panel) ?? tabs[0];

const KEYS: Partial<Record<ListPanel, string>> = {
  thumbnails: "p",
  outline: "t",
};

export const tabAtKey = (
  tabs: readonly ListTab[],
  key: string,
): ListTab | undefined =>
  tabs.find((tab) => (KEYS[tab.panel] ?? tab.offer?.value.key) === key);
