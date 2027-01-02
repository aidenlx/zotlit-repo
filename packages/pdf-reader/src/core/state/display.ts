import type { Contributed } from "#/core/extensions/contribution.ts";
import type { ReaderHost } from "#/core/host.ts";
import type { Form } from "#/core/shell/state.ts";
import type { ReaderIntent, ReaderState } from "#/core/types.ts";

import { stepped } from "#/core/state/zoom.ts";

export interface DisplayOption {
  readonly id: string;
  readonly label: string;
  readonly icon: string;
  readonly checked: boolean;
  readonly unavailable?: boolean;
  readonly choose: () => void;
}

export type DisplayRow =
  | {
      readonly kind: "zoom";
      readonly percent: number;
      readonly canZoomOut: boolean;
      readonly canZoomIn: boolean;
    }
  | {
      readonly kind: "choice";
      readonly id: "fit" | "pages";
      readonly options: readonly DisplayOption[];
    }
  | {
      readonly kind: "toggle";
      readonly id: string;
      readonly label: string;
      readonly icon?: string;
      readonly value: boolean;
      readonly set: (value: boolean) => void;
    };

export function displayRows({
  state,
  form,
  settings,
  host,
  columns,
  set,
}: {
  readonly state: ReaderState;
  readonly form: Form;
  readonly settings: Contributed["display-settings"];
  readonly host: Pick<ReaderHost, "t">;
  readonly columns?: {
    readonly available: boolean;
    readonly explain: () => void;
  };
  readonly set: (intent: ReaderIntent) => void;
}): readonly DisplayRow[] {
  const { scale, zoom, spread, themed, showPageLabels } = state;
  const ready = state.status === "ready";
  const fit = (
    value: "page-width" | "page-fit" | "page-height",
    label: string,
    icon: string,
  ): DisplayOption => ({
    id: value,
    label,
    icon,
    checked: zoom === value,
    choose: () => set({ zoom: value }),
  });
  const pages = (
    value: ReaderState["spread"],
    label: string,
    icon: string,
  ): DisplayOption => ({
    id: value,
    label,
    icon,
    checked: spread === value,
    choose: () => set({ spread: value }),
  });
  const rows: DisplayRow[] = [
    {
      kind: "zoom",
      percent: Math.round(scale * 100),
      canZoomOut: ready && stepped(scale, -1) !== scale,
      canZoomIn: ready && stepped(scale, 1) !== scale,
    },
    {
      kind: "choice",
      id: "fit",
      options: [
        fit(
          "page-width",
          host.t("pdf_reader_fit_width"),
          "lucide-move-horizontal",
        ),
        fit("page-fit", host.t("pdf_reader_whole_page"), "lucide-scan"),
        fit(
          "page-height",
          host.t("pdf_reader_fit_height"),
          "lucide-move-vertical",
        ),
        ...(columns
          ? [
              {
                id: "column",
                label: host.t("pdf_reader_one_column"),
                icon: "lucide-columns-2",
                checked: zoom === "column",
                unavailable: !columns.available,
                choose: columns.available
                  ? () => set({ zoom: "column" })
                  : columns.explain,
              },
            ]
          : []),
      ],
    },
  ];
  // Two pages stay on in a pane that turns narrow, so the way back to one page stays too.
  if (form === "wide" || form === "side" || spread !== "none")
    rows.push({
      kind: "choice",
      id: "pages",
      options: [
        pages(
          "none",
          host.t("pdf_reader_single_page"),
          "lucide-rectangle-vertical",
        ),
        pages("odd", host.t("pdf_reader_two_page_odd"), "lucide-book-open"),
        pages("even", host.t("pdf_reader_two_page_even"), "lucide-book-open"),
      ],
    });
  rows.push({
    kind: "toggle",
    id: "themed",
    label: host.t("pdf_reader_adapt_to_theme"),
    icon: "lucide-palette",
    value: themed,
    set: (value) => set({ themed: value }),
  });
  if (state.hasPageLabels)
    rows.push({
      kind: "toggle",
      id: "page-labels",
      label: host.t("pdf_reader_show_page_labels"),
      icon: "lucide-tag",
      value: showPageLabels,
      set: (value) => set({ showPageLabels: value }),
    });
  for (const { contributionId, value } of settings)
    for (const setting of value)
      rows.push({
        kind: "toggle",
        id: `${contributionId}:${setting.id}`,
        label: setting.name,
        value: setting.value,
        set: (next) => setting.set(next),
      });
  return rows;
}
