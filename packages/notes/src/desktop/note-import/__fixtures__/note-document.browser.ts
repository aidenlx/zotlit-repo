import TurndownService from "turndown";

import type { Attachment } from "@zotlit/db";

import type { NoteReferences } from "#desktop/note-import/note-parser.ts";
import {
  noteAnnotationKeys,
  noteReferences,
  parseNote,
} from "#desktop/note-import/note-parser.ts";

import { parseNoteSchema } from "#core/note-import/note-marks.ts";

export interface NoteInput {
  readonly html: string;
  readonly groupID?: number;
  readonly calloutByAnnotationKey?: Readonly<Record<string, string>>;
}

export interface NoteReport {
  readonly schema:
    | { readonly supported: true; readonly version: number }
    | {
        readonly supported: false;
        readonly version: number | null;
        readonly fallbackReason?: string;
      };
  readonly references: NoteReferences;
  readonly annotationKeys: readonly string[];
  readonly markdown: string;
  readonly renderedKeys: readonly (readonly string[])[];
}

declare const __NOTE_INPUTS__: Readonly<Record<string, NoteInput>>;

const storageImages = {
  get: (key: string) =>
    ({ key, path: "storage:img.png", linkMode: 4 }) as Attachment,
} as ReadonlyMap<string, Attachment>;

function report({
  html,
  calloutByAnnotationKey,
  ...input
}: NoteInput): NoteReport {
  const groupID = input.groupID ?? null;
  const schema = parseNoteSchema(
    new DOMParser().parseFromString(html, "text/html"),
  );
  const renderedKeys: (readonly string[])[] = [];
  const markdown = parseNote(TurndownService, html, {
    citedItems: new Map(),
    groupID,
    attachments: storageImages,
    useColoredHighlightSyntax: false,
    renderCite: (items) =>
      `[${items
        .map(({ citationKey, locator }) =>
          locator ? `@${citationKey}, ${locator}` : `@${citationKey}`,
        )
        .join("; ")}]`,
    embeddedImage: ({key}) => `[[${key}]]`,
    unknownImage: () => {},
    renderAnnotationParagraph:
      calloutByAnnotationKey &&
      ((keys) => {
        renderedKeys.push(keys);
        return new Map(
          keys.flatMap((key) =>
            calloutByAnnotationKey[key] === undefined
              ? []
              : [[key, calloutByAnnotationKey[key]]],
          ),
        );
      }),
  });
  return {
    schema: schema.supported
      ? { supported: true, version: schema.version }
      : schema,
    references: noteReferences(html, groupID),
    annotationKeys: noteAnnotationKeys(html),
    markdown,
    renderedKeys,
  };
}

export function run(): Record<string, NoteReport> {
  return Object.fromEntries(
    Object.entries(__NOTE_INPUTS__).map(([name, input]) => [
      name,
      report(input),
    ]),
  );
}
