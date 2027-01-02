/** @jsxImportSource preact */
import type { DisplayRow } from "#/core/state/display.ts";
import { useAtomValue } from "@effect/atom-react";
import { cx } from "class-variance-authority";
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";

import { IconButton } from "./native/icon-button.tsx";
import { Toggle } from "./native/toggle.tsx";

import { useChrome } from "#/core/chrome/model.ts";
import { readHoldUnit, writeHoldUnit } from "#/core/persist/settings.ts";
import { displayRows } from "#/core/state/display.ts";

type SegmentedPart = typeof import("./ui/segmented.tsx").Segmented;

type RowOf<K extends DisplayRow["kind"]> = Extract<
  DisplayRow,
  { readonly kind: K }
>;

const LINE =
  "zpr:flex zpr:min-h-9 zpr:items-center zpr:justify-between zpr:gap-3 zpr:finger:min-h-11";

const ZOOM_NAME = "zpr-display-zoom";
const PAGES_NAME = "zpr-display-pages";

function ZoomRow({ row }: { readonly row: RowOf<"zoom"> }): JSX.Element {
  const { host, actions } = useChrome();
  const { percent } = row;
  return (
    <div className={cx(LINE, "zpr:flex-wrap")}>
      <span id={ZOOM_NAME}>{host.t("pdf_reader_zoom")}</span>
      <div
        role="group"
        aria-labelledby={ZOOM_NAME}
        className="zpr:flex zpr:items-center zpr:gap-1"
      >
        <IconButton
          icon="lucide-minus"
          part="zoom-out"
          label={host.t("pdf_reader_zoom_out")}
          disabled={!row.canZoomOut}
          onClick={() => actions.command("zoom-out")}
        />
        <button
          type="button"
          data-zpr-part="zoom-percent"
          aria-label={host.t("pdf_reader_zoom_reset", { percent })}
          onClick={() => actions.set({ zoom: "page-width" })}
          className="zpr:min-h-8 zpr:min-w-16 zpr:tabular-nums zpr:finger:min-h-11"
        >
          {percent}%
        </button>
        <IconButton
          icon="lucide-plus"
          part="zoom-in"
          label={host.t("pdf_reader_zoom_in")}
          disabled={!row.canZoomIn}
          onClick={() => actions.command("zoom-in")}
        />
      </div>
    </div>
  );
}

function ChoiceRow({
  row,
  Segmented,
}: {
  readonly row: RowOf<"choice">;
  readonly Segmented: SegmentedPart;
}): JSX.Element {
  const { host } = useChrome();
  if (row.id === "fit")
    return <Segmented labelledBy={ZOOM_NAME} options={row.options} />;
  return (
    <div className="zpr:flex zpr:flex-col zpr:gap-1">
      <span id={PAGES_NAME}>{host.t("pdf_reader_pages")}</span>
      <Segmented labelledBy={PAGES_NAME} options={row.options} />
    </div>
  );
}

function HoldRow({
  Segmented,
}: {
  readonly Segmented: SegmentedPart;
}): JSX.Element {
  const { host } = useChrome();
  const [unit, setUnit] = useState(() => readHoldUnit(host));
  return (
    <div className="zpr:flex zpr:flex-col zpr:gap-1">
      <span id="zpr-display-hold">{host.t("pdf_reader_hold_unit")}</span>
      <Segmented
        labelledBy="zpr-display-hold"
        options={(["sentence", "word"] as const).map((id) => ({
          id,
          label: host.t(
            id === "sentence"
              ? "pdf_reader_hold_sentence"
              : "pdf_reader_hold_word",
          ),
          checked: unit === id,
          choose: () => {
            writeHoldUnit(host, id);
            setUnit(id);
          },
        }))}
      />
    </div>
  );
}

function ToggleRow({ row }: { readonly row: RowOf<"toggle"> }): JSX.Element {
  const name = `zpr-display-${row.id}`;
  return (
    <label className={LINE}>
      <span id={name}>{row.label}</span>
      <Toggle labelledBy={name} value={row.value} onChange={row.set} />
    </label>
  );
}

export function DisplayPanel(props: {
  readonly Segmented: SegmentedPart;
}): JSX.Element {
  const { host, state, shell, contributed, actions } = useChrome();
  const current = useAtomValue(state);
  const [available, setAvailable] = useState(false);
  const [explain, setExplain] = useState(false);
  useEffect(() => {
    let open = true;
    if (current.status === "ready")
      void actions.hasColumns().then((value) => {
        if (open) setAvailable(value);
      });
    return () => {
      open = false;
    };
  }, [actions, current.pageIndex, current.status]);
  const rows = displayRows({
    state: current,
    columns: {
      available: available || current.zoom === "column",
      explain: () => setExplain(true),
    },
    form: useAtomValue(shell).form,
    settings: useAtomValue(contributed)["display-settings"],
    host,
    set: (intent) => actions.set(intent),
  });
  return (
    <div className="zpr:flex zpr:flex-col zpr:gap-2 zpr:px-4 zpr:pt-1 zpr:pb-3 zpr:text-sm zpr:text-foreground">
      {explain && !available && (
        <div role="status">{host.t("pdf_reader_no_columns")}</div>
      )}
      {rows.map((row) => {
        if (row.kind === "zoom") return <ZoomRow key="zoom" row={row} />;
        return row.kind === "choice" ? (
          <ChoiceRow key={row.id} row={row} Segmented={props.Segmented} />
        ) : (
          <ToggleRow key={row.id} row={row} />
        );
      })}
      {host.ownTextSelection && <HoldRow Segmented={props.Segmented} />}
    </div>
  );
}
