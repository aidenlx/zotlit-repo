import { parseDocument, stringify } from "yaml";

import { regex } from "@zotlit/config/regex";
import {
  FIELD_ZOTERO_KEY,
  FIELD_ZOTERO_NOTE_KEY,
} from "@zotlit/plugin-kernel/constants.ts";

/**
 * The Zotero identity of a note file. A Literature Note holds `zotero-key`
 * and an Imported Note holds `zotero-note-key` (ADR 0001). This module is the
 * only code in @zotlit/notes that reads or writes the two keys, so every writer
 * keeps a file to one of them.
 */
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

/**
 * Adds the key of the identity to the frontmatter of a note's text. Returns
 * the text unchanged when its frontmatter holds either key already.
 */
export function withNoteIdentity(text: string, identity: NoteIdentity): string {
  const property = `${FIELD[identity.kind]}: ${stringify(identity.key).trimEnd()}`;
  const opening = OPENING.exec(text);
  if (opening) {
    const [, eol] = opening;
    let start = opening[0].length;
    while (start <= text.length) {
      const newline = text.indexOf("\n", start);
      const end = newline === -1 ? text.length : newline;
      if (text.slice(start, end).replace(/\r$/, "") === "---") {
        const properties = text.slice(opening[0].length, start);
        const document = parseDocument(properties);
        if (
          document.has(FIELD_ZOTERO_KEY) ||
          document.has(FIELD_ZOTERO_NOTE_KEY)
        )
          return text;
        return text.slice(0, start) + property + eol + text.slice(start);
      }
      if (newline === -1) break;
      start = newline + 1;
    }
  }
  const eol = /\r\n/.test(text) ? "\r\n" : "\n";
  return `---${eol}${property}${eol}---${eol}${text}`;
}
