import type { CitationOccurrence } from "#obsidian/citation-index/service.ts";
import type { DocumentPresentation } from "#obsidian/pandoc/document-presentation.ts";
import { Effect, Option, Stream } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { TFile } from "obsidian";

import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { held, viewRuntime } from "@zotlit/obsidian-kit/view-atoms.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { activeNoteAtom } from "@zotlit/plugin-services/obsidian/note-index/atoms.ts";

import { flashOccurrence } from "#obsidian/citation-index/reveal-occurrence.ts";
import { CitekeyEditor } from "#obsidian/citekey-editor/service.ts";
import {
  documentPresentation,
  profileReaderOf,
  samePresentation,
} from "#obsidian/pandoc/document-presentation.ts";
import { ProfileStyles } from "#obsidian/pandoc/profile-styles.ts";

export const metadataRevisionAtom = held(
  Stream.unwrap(
    Effect.map(MetadataCache, (metadata) =>
      Stream.scan(
        metadata.changes,
        () => 0,
        (revision) => revision + 1,
      ),
    ),
  ),
  0,
);
export const noteMetadataRevisionAtom = Atom.family((path: string) =>
  held(
    Stream.unwrap(
      Effect.map(MetadataCache, (metadata) =>
        Stream.scan(
          Stream.filter(
            metadata.changes,
            (event) => event._tag === "changed" && event.file.path === path,
          ),
          () => 0,
          (revision) => revision + 1,
        ),
      ),
    ),
    0,
  ),
);
const profileRevisionAtom = held(
  Stream.unwrap(
    Effect.map(ProfileStyles, (profile) =>
      Stream.scan(
        profile.changes,
        () => 0,
        (revision) => revision + 1,
      ),
    ),
  ),
  0,
);

export interface ReferencesSelection {
  readonly file: TFile | null;
  readonly path: string | null;
  readonly presentation: DocumentPresentation;
  readonly ready: boolean;
}
const NO_SELECTION: ReferencesSelection = {
  file: null,
  path: null,
  presentation: { kind: "read", presentation: {} },
  ready: false,
};
const selectionRead = viewRuntime.atom((get) => {
  get(activeNoteAtom);
  get(metadataRevisionAtom);
  get(profileRevisionAtom);
  return Effect.gen(function* () {
    // Obsidian defers file-open, so the active note atom can lag behind the workspace.
    const active = yield* (yield* Workspace).getActiveFile;
    const file = active
      ? yield* (yield* Vault).getFileByPath(active.path)
      : null;
    const markdown = file?.extension === "md" ? file : null;
    const metadata = yield* MetadataCache;
    const profile = yield* ProfileStyles;
    const context = yield* Effect.context<never>();
    const run = Effect.runSyncWith(context);
    const reader = profileReaderOf(profile, run);
    const { outcome } = reader;
    const cache = markdown ? yield* metadata.fileCache(markdown) : null;
    return {
      file: markdown,
      path: markdown?.path ?? null,
      ready: outcome.state === "ready" || outcome.state === "failed",
      presentation: markdown
        ? documentPresentation({ getFileCache: () => cache }, markdown, reader)
        : NO_SELECTION.presentation,
    } satisfies ReferencesSelection;
  });
});

export const referencesSelectionAtom = Atom.make((get): ReferencesSelection => {
  const result = get(selectionRead);
  const previous = Option.getOrElse(
    get.self<ReferencesSelection>(),
    () => NO_SELECTION,
  );
  if (AsyncResult.isFailure(result)) return previous;
  const next = Option.getOrElse(AsyncResult.value(result), () => previous);
  return next.path === previous.path &&
    next.ready === previous.ready &&
    samePresentation(next.presentation, previous.presentation)
    ? previous
    : next;
});

export const openIndexedKeyCommand = Atom.keepAlive(
  viewRuntime.fn(
    (key: string) =>
      Effect.gen(function* () {
        yield* (yield* CitekeyEditor).openIndexedKey(key, false);
      }).pipe(withLogCategory("references")),
    { concurrent: true },
  ),
);
export const engineHintDismissedAtom = Atom.keepAlive(Atom.make(false));

export const openReferenceLinkCommand = viewRuntime.fn(
  (target: { readonly linkpath: string; readonly sourcePath: string }) =>
    Effect.gen(function* () {
      yield* (yield* Workspace).openLinkText(
        target.linkpath,
        target.sourcePath,
        { newLeaf: false },
      );
    }).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Could not open the Literature Note", { error }),
      ),
      withLogCategory("references"),
    ),
);

export const revealReferenceOccurrenceCommand = viewRuntime.fn(
  (target: {
    readonly sourcePath: string;
    readonly occurrence: CitationOccurrence;
  }) =>
    Effect.gen(function* () {
      const workspace = yield* Workspace;
      const view = (yield* workspace.markdownViews).find(
        (view) => view.file?.path === target.sourcePath,
      );
      if (!view) return;
      yield* workspace.setActiveLeaf(view.leaf, { focus: true });
      yield* Effect.sync(() => flashOccurrence(view, target.occurrence));
    }),
);
