import type { MatchKey } from "@zotlit/shared/text-norm";

import type { Hit, Quote } from "./match.ts";
import {
  COMPARISON,
  hitOf,
  isInNumber,
  numberLead,
  numberTail,
} from "./match.ts";
import type { PageRun } from "./page-run.ts";

/** The units of prefix and suffix that must agree. */
export const CONTEXT_GATE = 16;
export const CONTEXT_PER_EDIT = 8;
const SHORTEST_CONTEXT = 8;
/** The units that must agree directly before and after the text: no other thing tells where a text that differs ends. */
const EDGE = 4;

const SHORTEST_TEXT = 4;
const UNITS_PER_EDIT = 32;
const editLimit = (length: number): number =>
  length < SHORTEST_TEXT ? 0 : 1 + Math.floor(length / UNITS_PER_EDIT);

/** The places where `exact` differs by a few characters and its context agrees. A number, a sign and the voicing of a kana must stay. */
export function fuzzyHits(quote: Quote, run: PageRun): Hit[] {
  const { folded } = quote;
  const [from, to] = quote.exact;
  const context = folded.length - (to - from);
  const limit = editLimit(to - from);
  if (context < SHORTEST_CONTEXT || limit === 0) return [];
  const gate = Math.min(CONTEXT_GATE, context);
  // One side has at least half of the units that must agree.
  const seed = Math.ceil(gate / 2);
  const exact = folded.slice(from, to);
  const numbers = numbersOf(quote.key, quote.exact);
  const reversed = exact.split("").toReversed().join("");
  const found = new Map<string, Hit>();
  const before = folded.slice(Math.max(0, from - EDGE), from);
  const after = folded.slice(to, to + EDGE);
  const add = (start: number, end: number, edits: number) => {
    const id = `${start}-${end}`;
    if (
      found.has(id) ||
      end <= start ||
      run.folded.slice(Math.max(0, start - before.length), start) !== before ||
      !run.folded.startsWith(after, end)
    )
      return;
    const hit = hitOf(quote, run, { parts: [[start, end]], edits });
    if (
      hit.agreement >=
        Math.min(CONTEXT_GATE + edits * CONTEXT_PER_EDIT, context) &&
      numbersOf(run.key, [start, end]) === numbers &&
      keepsVoicing(exact, run.folded.slice(start, end), edits)
    )
      found.set(id, hit);
  };
  const reach = exact.length + limit;
  if (from >= seed)
    for (const start of endsOf(run.folded, folded.slice(from - seed, from))) {
      const text = run.folded.slice(start, start + reach);
      for (const { length, edits } of prefixesWithin(exact, text, limit))
        add(start, start + length, edits);
    }
  if (folded.length - to >= seed)
    for (const seedEnd of endsOf(run.folded, folded.slice(to, to + seed))) {
      const end = seedEnd - seed;
      const text = run.folded
        .slice(Math.max(0, end - reach), end)
        .split("")
        .toReversed()
        .join("");
      for (const { length, edits } of prefixesWithin(reversed, text, limit))
        add(end - length, end, edits);
    }
  return [...found.values()];
}

function* endsOf(text: string, part: string): Generator<number> {
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1))
    yield at + part.length;
}

interface Alignment {
  readonly length: number;
  readonly edits: number;
}

/** The prefixes of `text` that become `exact` with `limit` edits or fewer. */
function prefixesWithin(
  exact: string,
  text: string,
  limit: number,
): Alignment[] {
  const width = 2 * limit + 1;
  const tooMany = limit + 1;
  let row = Array.from({ length: width }, (_, band) =>
    band < limit ? tooMany : band - limit,
  );
  for (let at = 1; at <= exact.length; at++) {
    const next: number[] = [];
    let fewest = tooMany;
    for (let band = 0; band < width; band++) {
      const length = at + band - limit;
      let edits = tooMany;
      if (length === 0) edits = at;
      else if (length > 0 && length <= text.length)
        edits = Math.min(
          row[band]! + (exact[at - 1] === text[length - 1] ? 0 : 1),
          (row[band + 1] ?? tooMany) + 1,
          (next[band - 1] ?? tooMany) + 1,
        );
      next.push(Math.min(edits, tooMany));
      fewest = Math.min(fewest, edits);
    }
    if (fewest > limit) return [];
    row = next;
  }
  return row.flatMap((edits, band) =>
    edits <= limit ? [{ length: exact.length + band - limit, edits }] : [],
  );
}

/** The numbers of a part of a text, each with its sign, comparison and decimal marks, and with the digits that go on after the end. */
function numbersOf(
  key: MatchKey,
  [start, end]: readonly [number, number],
): string {
  const parts: string[] = [];
  for (let unit = start; unit < end; unit++) {
    const c = key.text[unit]!;
    if (isInNumber(key, unit)) {
      const goesOn =
        unit > start && isInNumber(key, unit - 1) && key.gaps[unit] === 0;
      parts.push(goesOn ? c : ` ${numberLead(key, unit)}|${c}`);
    } else if (COMPARISON.test(c)) parts.push(` ${c}`);
  }
  if (isInNumber(key, end - 1)) parts.push(`|${numberTail(key, end)}`);
  return parts.join("");
}

const VOICING = /[\u{3099}\u{309a}]/gu;
const unvoiced = (text: string): string =>
  text.normalize("NFD").replaceAll(VOICING, "").normalize("NFC");

/** "ガラス" and "カラス" are two words. An edit of the voicing alone is gone when neither text has it. */
function keepsVoicing(exact: string, text: string, edits: number): boolean {
  const [one, other] = [unvoiced(exact), unvoiced(text)];
  if (one === exact && other === text) return true;
  return !prefixesWithin(one, other, edits).some(
    (found) => found.length === other.length && found.edits < edits,
  );
}
