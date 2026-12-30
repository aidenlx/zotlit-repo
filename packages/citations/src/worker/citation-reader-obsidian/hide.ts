import type { Source } from "#worker/citation-reader/source.ts";

import { dynamicRegExp } from "@zotlit/config/regex";

// What Obsidian hides from a note before the ported reader sees it. No file of the port imports this one.
import { Chunk, rootOffset } from "#worker/citation-reader/source.ts";

/** What a rule reads at one place: the text up to `end`. Hidden text is cut out; other text stays, and no rule looks inside it. */
export interface Token {
  readonly end: number;
  readonly hidden: boolean;
}

/** One piece of Obsidian syntax. */
export interface Rule {
  readonly name: string;
  /** The characters that can start it. */
  readonly opens: string;
  /** The token that starts at `at`, or null. `text` has no tab and no `\r`. */
  read(text: string, at: number): Token | null;
}

/** A hidden part, in offsets of the note. */
export interface HiddenRange {
  readonly rule: string;
  readonly start: number;
  readonly end: number;
}

export interface Visible {
  /** The note without its hidden parts. Each character still knows its place in the note. */
  readonly source: Source;
  readonly hidden: readonly HiddenRange[];
}

/** Reads from left to right. The first rule that opens wins, and takes its text whole; at one place, the order of `rules` decides. */
export function hide(note: Source, rules: readonly Rule[]): Visible {
  const { s } = note;
  // The reader needs the three line breaks that end each source.
  const last = s.length - 3;
  const opener = dynamicRegExp(
    "Match the opening characters of installed rules",
    `[${rules
      .map((r) => r.opens)
      .join("")
      .replaceAll(/[\\\]^-]/g, "\\$&")}]`,
    "g",
  );
  const hidden: HiddenRange[] = [];
  const visible = new Chunk(note);
  let shown = 0;
  for (let m = opener.exec(s); m && m.index < last; m = opener.exec(s)) {
    const at = m.index;
    for (const rule of rules) {
      const token = rule.opens.includes(s[at]!) ? rule.read(s, at) : null;
      if (token === null) continue;
      if (token.hidden) {
        const end = Math.min(token.end, last);
        visible.slice(shown, at);
        shown = end;
        hidden.push({
          rule: rule.name,
          start: rootOffset(note, at),
          end: rootOffset(note, end - 1) + 1,
        });
      }
      opener.lastIndex = token.end;
      break;
    }
  }
  if (hidden.length === 0) return { source: note, hidden };
  return { source: visible.slice(shown, s.length).done(note.depth), hidden };
}
