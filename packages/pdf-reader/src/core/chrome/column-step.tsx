/** @jsxImportSource preact */
import type { ReaderHost } from "#/core/host.ts";
import type { Columns, Side } from "#/core/shell/columns.ts";
import type { ReaderPage } from "#/core/types.ts";
import { render } from "preact";

import { HostIcon } from "./controls.tsx";

export const STEP_LAYER = "column-step";

export function drawColumnSteps(
  page: ReaderPage,
  columns: Columns,
  {
    host,
    last,
    next,
  }: {
    readonly host: ReaderHost;
    readonly last: boolean;
    readonly next: (side: Side) => void;
  },
): void {
  render(
    <>
      {([0, 1] as const).map((side) => {
        if (side === 1 && last) return null;
        const [left, bottom, right] = columns[side];
        const { top } = page.toBox([left, bottom, right, bottom]);
        const center = (left + right) / 2;
        return (
          <button
            key={side}
            type="button"
            data-zpr-part={side === 0 ? "next-column" : "next-page-column"}
            className="zpr:pointer-events-auto zpr:absolute zpr:z-10 zpr:min-h-8 zpr:-translate-x-1/2 zpr:gap-1 zpr:whitespace-nowrap zpr:finger:min-h-11"
            style={{
              left: page.toBox([center, bottom, center, bottom]).left,
              top: `calc(${top} + 4px)`,
            }}
            onClick={() => next(side)}
          >
            {host.t(
              side === 0 ? "pdf_reader_next_column" : "pdf_reader_next_page",
            )}
            <HostIcon
              host={host}
              name={
                side === 0
                  ? "lucide-corner-right-up"
                  : "lucide-corner-left-down"
              }
            />
          </button>
        );
      })}
    </>,
    page.layer(STEP_LAYER),
  );
}
