import type { QueryViewCapabilities } from "./view.tsx";

export type QueryToolbarControl =
  | "view"
  | "results"
  | "sort"
  | "group"
  | "filter"
  | "properties"
  | "display"
  | "search"
  | "open-file"
  | "save-as";

export type DisplayPage =
  | "filter"
  | "sort"
  | "group"
  | "properties"
  | "results";

export function queryToolbarControls(
  can: QueryViewCapabilities,
  host: {
    readonly openFile: boolean;
    readonly saveAs: boolean;
    readonly layout: "full" | "phone";
  },
): QueryToolbarControl[] {
  return [
    ...(can.views ? (["view"] as const) : []),
    ...(host.layout === "phone"
      ? (["display"] as const)
      : ([
          "results",
          "sort",
          ...(can.group ? (["group"] as const) : []),
          ...(can.filter ? (["filter"] as const) : []),
          ...(can.properties ? (["properties"] as const) : []),
        ] as const)),
    ...(can.search ? (["search"] as const) : []),
    ...(host.openFile ? (["open-file"] as const) : []),
    ...(host.saveAs ? (["save-as"] as const) : []),
  ];
}

export function displayPages(can: QueryViewCapabilities): DisplayPage[][] {
  const groups: DisplayPage[][] = [
    can.filter ? ["filter"] : [],
    [
      "sort",
      ...(can.group ? (["group"] as const) : []),
      ...(can.properties ? (["properties"] as const) : []),
    ],
    ["results"],
  ];
  return groups.filter((pages) => pages.length > 0);
}
