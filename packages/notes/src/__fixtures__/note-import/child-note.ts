import TurndownService from "turndown";

import { createNoteParser } from "#desktop/note-import/note-parser.ts";
import type { NoteParser } from "#desktop/note-import/service.ts";

/** One block of a Zotero note, with what the note parser finds in it. */
interface ChildNoteBlock {
  readonly html: string;
  /** The block is a paragraph that holds this annotation and nothing else. */
  readonly annotationKey?: string;
  readonly citedIndexedKey?: string;
  readonly attachmentKey?: string;
}

const notes = new Map<string, readonly ChildNoteBlock[]>();

export function childNote(...blocks: readonly ChildNoteBlock[]): string {
  const html = `<div data-schema-version="10">${blocks.map((block) => block.html).join("")}</div>`;
  notes.set(html, blocks);
  return html;
}

function blocksOf(html: string): readonly ChildNoteBlock[] {
  const blocks = notes.get(html);
  if (!blocks) throw new Error(`Make this note with childNote: ${html}`);
  return blocks;
}

const uniqueKeys = (keys: readonly (string | undefined)[]) => [
  ...new Set(keys.filter((key) => key !== undefined)),
];

/** Answers for the notes of `childNote` in Node, which has no HTML document to read. */
export const childNoteParser: typeof NoteParser.Service = {
  references: (html) => ({
    citedIndexedKeys: uniqueKeys(
      blocksOf(html).map((block) => block.citedIndexedKey),
    ),
    attachmentKeys: uniqueKeys(
      blocksOf(html).map((block) => block.attachmentKey),
    ),
  }),
  annotationKeys: (html) =>
    uniqueKeys(blocksOf(html).map((block) => block.annotationKey)),
  markdown(html, { renderAnnotationParagraph, ...deps }) {
    const blocks = blocksOf(html);
    const keys = this.annotationKeys(html);
    const callouts =
      keys.length > 0 ? renderAnnotationParagraph?.(keys) : undefined;
    const turndown = createNoteParser(TurndownService, {
      ...deps,
      citationMap: new Map(),
      citationSnapshots: new Map(),
    });
    return blocks
      .map(({ html: block, annotationKey }) => {
        const callout =
          annotationKey === undefined ? undefined : callouts?.get(annotationKey);
        return callout?.trim() || turndown.turndown(block);
      })
      .join("\n\n");
  },
};
