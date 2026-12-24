import type {
  LinkPlan,
  NoteClue,
  PaperMatch,
  ScannedNote,
} from "#core/link-notes/plan.ts";
// Reads the notes of a folder and finds the paper of each one.
import { Effect } from "effect";

import { CitationLookup } from "@zotlit/citations/obsidian/citation-index/lookup-service.ts";
import {
  joinFolderPath,
  normalizeFolderPath,
} from "@zotlit/obsidian-kit/ensure-folder.ts";
import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import {
  FIELD_ZOTERO_KEY,
  FIELD_ZOTERO_NOTE_KEY,
} from "@zotlit/plugin-kernel/constants.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { LibraryScope as SavedLibraryScope } from "@zotlit/zotero-reads/contract/library-scope.ts";
import type { WorkLabelSource } from "@zotlit/zotero-reads/contract/rpc.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import { firstMatch, noteClues, planLinks } from "#core/link-notes/plan.ts";
import { hasReadableProperties } from "#core/link-notes/zotero-key.ts";

export type LinkNotesServices =
  | CitationLookup
  | LibraryScope
  | MetadataCache
  | NoteIndex
  | Vault
  | ZoteroReads;

export interface LinkScan {
  readonly plan: LinkPlan;
  readonly titles: ReadonlyMap<string, string | null>;
}

function inLibraryScope(scope: SavedLibraryScope, indexedKey: string): boolean {
  if (scope.mode === "all") return true;
  const groupID = parseIndexedKey(indexedKey)?.groupID ?? null;
  return scope.libraries.some((library) =>
    library.type === "personal"
      ? groupID === null
      : library.groupID === groupID,
  );
}

export const notesInFolder = Effect.fn("LinkNotes.notesInFolder")(function* (
  folder: string,
) {
  const prefix = joinFolderPath(normalizeFolderPath(folder.trim()), "");
  const files = yield* (yield* Vault).getMarkdownFiles;
  return files
    .filter((file) => file.path.startsWith(prefix))
    .sort((a, b) => a.path.localeCompare(b.path));
});

export const scanFolder = Effect.fn("LinkNotes.scanFolder")(function* (
  folder: string,
) {
  const vault = yield* Vault;
  const metadata = yield* MetadataCache;
  const noteIndex = yield* NoteIndex;
  const lookup = yield* CitationLookup;
  const reads = yield* ZoteroReads;
  const scope = yield* (yield* LibraryScope).effective;
  const files = yield* notesInFolder(folder);
  const read = yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        const frontmatter = (yield* metadata.fileCache(file))?.frontmatter;
        if (
          frontmatter &&
          (Object.hasOwn(frontmatter, FIELD_ZOTERO_KEY) ||
            Object.hasOwn(frontmatter, FIELD_ZOTERO_NOTE_KEY))
        )
          return { file, state: "linked" as const };
        const text = yield* vault.cachedRead(file);
        if (!hasReadableProperties(text))
          return { file, state: "unreadable" as const };
        return {
          file,
          state: "searched" as const,
          clues: noteClues({ basename: file.basename, frontmatter, text }),
        };
      }),
    { concurrency: 1 },
  );
  const clues = read.flatMap((note) =>
    note.state === "searched" ? note.clues : [],
  );
  const citekeys = [
    ...new Set(
      clues.flatMap((clue) => (clue.source === "link" ? [] : [clue.citekey])),
    ),
  ];
  const answer =
    citekeys.length > 0 ? yield* lookup.read({ citekeys }) : undefined;
  const resolutionOf = (clue: Exclude<NoteClue, { source: "link" }>) =>
    answer?.resolve(clue.citekey) ?? { kind: "missing" as const };
  const keys = new Set<string>();
  for (const clue of clues) {
    if (clue.source === "link") {
      if (inLibraryScope(scope, clue.indexedKey)) keys.add(clue.indexedKey);
      continue;
    }
    const resolution = resolutionOf(clue);
    if (resolution.kind === "unique") keys.add(resolution.item.indexedKey);
    else if (resolution.kind === "ambiguous")
      for (const candidate of resolution.candidates)
        keys.add(candidate.indexedKey);
  }
  const labels: ReadonlyMap<string, WorkLabelSource> =
    keys.size > 0
      ? yield* reads.reads.WorkLabels({ indexedKeys: [...keys] })
      : new Map();
  const matchOf = (clue: NoteClue): PaperMatch => {
    if (clue.source === "link")
      return inLibraryScope(scope, clue.indexedKey) &&
        labels.has(clue.indexedKey)
        ? { kind: "unique", indexedKey: clue.indexedKey }
        : { kind: "missing" };
    const resolution = resolutionOf(clue);
    if (resolution.kind === "unique")
      return { kind: "unique", indexedKey: resolution.item.indexedKey };
    if (resolution.kind === "ambiguous")
      return {
        kind: "ambiguous",
        candidates: resolution.candidates.map((item) => item.indexedKey),
      };
    return { kind: "missing" };
  };
  const scanned = read.map((note): ScannedNote =>
    note.state === "searched"
      ? {
          path: note.file.path,
          state: note.state,
          ...firstMatch(note.clues, matchOf),
        }
      : { path: note.file.path, state: note.state },
  );
  yield* noteIndex.whenIndexed;
  const literatureNotes = new Map<string, readonly string[]>();
  for (const note of scanned)
    if (note.state === "searched" && note.match.kind === "unique") {
      const { indexedKey } = note.match;
      const held = yield* noteIndex.getNotesByItemKey(indexedKey);
      literatureNotes.set(
        indexedKey,
        held.map((file) => file.path),
      );
    }
  return {
    plan: planLinks(
      scanned,
      (indexedKey) => literatureNotes.get(indexedKey) ?? [],
    ),
    titles: new Map(
      [...labels].map(([indexedKey, label]) => [indexedKey, label.title]),
    ),
  } satisfies LinkScan;
});
