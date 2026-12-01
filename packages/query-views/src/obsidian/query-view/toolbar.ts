import type { QueryViewCapabilities } from "./view.tsx";

export type QueryToolbarControl =
  | "view"
  | "results"
  | "sort"
  | "group"
  | "filter"
  | "properties"
  | "search"
  | "open-file"
  | "save-as";

export function queryToolbarControls(
  can: QueryViewCapabilities,
  host: { readonly openFile: boolean; readonly saveAs: boolean },
): QueryToolbarControl[] {
  return [
    ...(can.views ? (["view"] as const) : []),
    "results",
    "sort",
    ...(can.group ? (["group"] as const) : []),
    ...(can.filter ? (["filter"] as const) : []),
    ...(can.properties ? (["properties"] as const) : []),
    ...(can.search ? (["search"] as const) : []),
    ...(host.openFile ? (["open-file"] as const) : []),
    ...(host.saveAs ? (["save-as"] as const) : []),
  ];
}
