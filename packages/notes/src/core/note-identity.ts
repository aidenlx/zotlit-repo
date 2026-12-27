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
const CLOSING = regex("\n---[ \t]*(?:\r?\n|$)");

interface PropertyBlock {
  readonly source: string;
  readonly closingLineStart: number;
  readonly eol: string;
}

/** The property block with the same start and end as in Obsidian. */
function propertyBlock(text: string): PropertyBlock | null {
  const opening = OPENING.exec(text);
  const closing = CLOSING.exec(text);
  if (!opening || !closing) return null;
  const closingLineStart = closing.index + 1;
  return {
    source: text.slice(opening[0].length, closingLineStart),
    closingLineStart,
    eol: opening[1],
  };
}

const ADDED_LINE = "zotlit-added-line: true";

/**
 * The properties as Obsidian reads them with one more line at the end. `null`
 * when Obsidian then reads no property: the YAML has an error, is not a map,
 * or is a map that takes no more lines, such as JSON.
 */
function extendedProperties(
  source: string,
): Readonly<Record<string, unknown>> | null {
  try {
    const value: unknown = parse(source + ADDED_LINE, { logLevel: "error" });
    return typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function canAddProperty(text: string): boolean {
  const block = propertyBlock(text);
  return block === null || extendedProperties(block.source) !== null;
}

/**
 * Adds the key of the identity to the frontmatter of a note's text. Returns
 * the text unchanged when its frontmatter holds either key already, or when
 * Obsidian could not read the frontmatter with the key. The new text has no
 * byte order mark, because `processFrontMatter` of Obsidian writes a second
 * block above one.
 */
export function withNoteIdentity(
  fileText: string,
  identity: NoteIdentity,
): string {
  const text = fileText.replace(/^\uFEFF/, "");
  const property = `${FIELD[identity.kind]}: ${stringify(identity.key).trimEnd()}`;
  const block = propertyBlock(text);
  if (block) {
    const properties = extendedProperties(block.source);
    if (properties === null || hasNoteIdentity(properties)) return fileText;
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
