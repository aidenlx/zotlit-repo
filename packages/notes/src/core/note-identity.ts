import { parse, stringify } from "yaml";

import { regex } from "@zotlit/config/regex";
import {
  FIELD_ZOTERO_KEY,
  FIELD_ZOTERO_NOTE_KEY,
} from "@zotlit/plugin-kernel/constants.ts";

export type NoteIdentity =
  | { readonly kind: "literature-note"; readonly key: string }
  | { readonly kind: "imported-note"; readonly key: string };

const FIELD: Record<NoteIdentity["kind"], string> = {
  "literature-note": FIELD_ZOTERO_KEY,
  "imported-note": FIELD_ZOTERO_NOTE_KEY,
};

const OTHER_FIELD: Record<NoteIdentity["kind"], string> = {
  "literature-note": FIELD_ZOTERO_NOTE_KEY,
  "imported-note": FIELD_ZOTERO_KEY,
};

/** True when the frontmatter holds `zotero-key` or `zotero-note-key`, with any value. */
export function hasNoteIdentity(
  frontmatter: Readonly<Record<string, unknown>>,
): boolean {
  return (
    Object.hasOwn(frontmatter, FIELD_ZOTERO_KEY) ||
    Object.hasOwn(frontmatter, FIELD_ZOTERO_NOTE_KEY)
  );
}

/** The `zotero-key` value of the frontmatter, as written. */
export function literatureNoteKeyOf(
  frontmatter: Readonly<Record<string, unknown>>,
): unknown {
  return frontmatter[FIELD_ZOTERO_KEY];
}

/** Sets the key of the identity and removes the key of the other note kind. */
export function stampNoteIdentity(
  frontmatter: Record<string, unknown>,
  identity: NoteIdentity,
): void {
  delete frontmatter[OTHER_FIELD[identity.kind]];
  frontmatter[FIELD[identity.kind]] = identity.key;
}

const OPENING = regex("^---(\r?\n)");

interface PropertyBlock {
  readonly source: string;
  readonly closingLineStart: number;
  readonly eol: string;
}

function propertyBlock(text: string): PropertyBlock | null {
  const opening = OPENING.exec(text);
  if (!opening) return null;
  const from = opening[0].length;
  let start = from;
  while (start <= text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    if (text.slice(start, end).replace(/\r$/, "") === "---")
      return {
        source: text.slice(from, start),
        closingLineStart: start,
        eol: opening[1],
      };
    if (newline === -1) break;
    start = newline + 1;
  }
  return null;
}

/**
 * The properties as Obsidian reads them. `null` when the
 * YAML has an error or is not a map, where Obsidian reads no property.
 */
function readProperties(
  source: string,
): Readonly<Record<string, unknown>> | null {
  try {
    const value: unknown = parse(source, { logLevel: "error" }) ?? {};
    return typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** False when the note has a property block that Obsidian cannot read. */
export function hasReadableProperties(text: string): boolean {
  const block = propertyBlock(text);
  return block === null || readProperties(block.source) !== null;
}

/**
 * Adds the key of the identity to the frontmatter of a note's text. Returns
 * the text unchanged when its frontmatter holds either key already, or when
 * Obsidian cannot read the frontmatter.
 */
export function withNoteIdentity(text: string, identity: NoteIdentity): string {
  const property = `${FIELD[identity.kind]}: ${stringify(identity.key).trimEnd()}`;
  const block = propertyBlock(text);
  if (block) {
    const properties = readProperties(block.source);
    if (properties === null || hasNoteIdentity(properties)) return text;
    return (
      text.slice(0, block.closingLineStart) +
      property +
      block.eol +
      text.slice(block.closingLineStart)
    );
  }
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  return `---${eol}${property}${eol}---${eol}${text}`;
}
