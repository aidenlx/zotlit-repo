import type { StructuredChar } from "#chars.ts";

import type { RaisedRun } from "@zotlit/db/pdf-record";

import type { PdfChar } from "./source.ts";
import { tenth } from "./source.ts";

import { median, textFromStart } from "#printed-lines.ts";

/** A part of the font size of the line. Fonts of one line can have baselines that differ by less. */
const SAME_BASELINE = 0.1;

type PlacedChar = StructuredChar & Pick<PdfChar, "rise">;

interface PlacedRun extends Pick<RaisedRun, "fontSize" | "rise"> {
  readonly first: number;
  last: number;
}

export function raisedRuns(
  chars: readonly PlacedChar[],
  baseline: number,
): RaisedRun[] {
  if (chars[0]!.rotation !== 0) return [];
  const printed = [...chars.entries()].filter(
    ([, { c, ignorable }]) => !ignorable && c.trim() !== "",
  );
  if (printed.length === 0) return [];
  const lineSize = median(printed.map(([, { fontSize }]) => fontSize));

  const runs: PlacedRun[] = [];
  let run: PlacedRun | undefined;
  for (const [at, char] of printed) {
    const above = char.baseline + char.rise - baseline;
    const fontSize = tenth(char.fontSize);
    const rise = tenth(above);
    if (above <= lineSize * SAME_BASELINE) run = undefined;
    else if (run?.fontSize === fontSize && run.rise === rise) run.last = at;
    else runs.push((run = { first: at, last: at, fontSize, rise }));
  }

  return runs.flatMap(({ first, last, fontSize, rise }) => {
    const start = textFromStart(chars.slice(0, first)).length;
    const end = textFromStart(chars.slice(0, last + 1)).trimEnd().length;
    // A raised accent joins the letter before it and has no place of its own.
    return start < end ? [{ span: [start, end], fontSize, rise }] : [];
  });
}
