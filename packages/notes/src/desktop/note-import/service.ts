import type {
  ProfileBindingSettings,
  ResolvedProfile,
} from "#obsidian/profile/bindings.ts";
import type { ProfileOperationError } from "#obsidian/profile/service.ts";
import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import type { TFile } from "obsidian";
import { normalizePath, stringifyYaml } from "obsidian";

import { outcomeScope } from "@zotlit/annotations/obsidian/excerpt-image/outcome-scope.ts";
import type { ExcerptOutcomeScope } from "@zotlit/annotations/obsidian/excerpt-image/outcome-scope.ts";
import {
  ExcerptPreparation,
  renderUntilNoDrafts,
} from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type {
  ExcerptPrepareError,
  PreparedExcerpts,
} from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type {
  AnnotationSources,
  Attachment,
  ChildNote,
  Item,
  Note,
} from "@zotlit/db";
import { attachmentToTemplateData } from "@zotlit/db";
import { attachmentAbsPath, parseAttachmentPath } from "@zotlit/db/path";
import type { AttachmentPathContext } from "@zotlit/db/path";
import { processLiveText } from "@zotlit/obsidian-kit/effect-live-text.ts";
import {
  joinFolderPath,
  normalizeFolderPath,
} from "@zotlit/obsidian-kit/ensure-folder.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { unknownProfileDiagnostic } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { formatErrorMessage } from "@zotlit/obsidian-kit/toast.ts";
import { ensureVaultFolder } from "@zotlit/obsidian-kit/vault-folder.ts";
import {
  FIELD_LITERATURE_NOTE_PROFILE,
  FIELD_ZOTERO_LASTMOD,
  stringifyInstant,
} from "@zotlit/plugin-kernel/constants.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type {
  VaultError,
  VaultFolderBlockedError,
} from "@zotlit/plugin-kernel/vault-errors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  ZoteroFileRefusal,
  ZoteroFilesError,
} from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { AttachmentImport } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import type {
  AttachmentFlushError,
  AttachmentImportBatch,
  NoteImageSource,
} from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { libraryFilePaths } from "@zotlit/plugin-services/obsidian/library-source/paths.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type { ZoteroFileRecord } from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";
import {
  UNRECORDED_ZOTERO_FILE,
  zoteroFileRecords,
} from "@zotlit/plugin-services/obsidian/zotero-files/file-record.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import {
  MAX_SEGMENT_BYTES,
  normalizeFilename,
  truncateToByteLimit,
} from "@zotlit/templates";
import { readDisplayRef } from "@zotlit/zotero-reads/client/display-ref.ts";
import type { ZoteroReadsApi } from "@zotlit/zotero-reads/client/service.ts";

import type { NoteReferences, ParseNoteDeps } from "./note-parser.ts";
import {
  noteAnnotationKeys,
  noteReferences,
  parseNote,
} from "./note-parser.ts";

import { randomFilenameId } from "#core/note-feature/filename.ts";
import { stampNoteIdentity } from "#core/note-identity.ts";
import { getProfileBinding } from "#obsidian/profile/bindings.ts";
import { Profile } from "#obsidian/profile/service.ts";
import { renderAnnotationSources } from "#obsidian/template/annotation-render.ts";
import { Template } from "#obsidian/template/service.ts";
import { syncTemplate } from "#obsidian/template/sync-template.ts";
import { printedZoteroFiles } from "#obsidian/template/zotero-files.ts";

const WRITE_CONCURRENCY = 16;

const SUFFIX_LENGTH = 6;
const MAX_IMPORT_BASE_BYTES = MAX_SEGMENT_BYTES - 1 - SUFFIX_LENGTH - 3;

export type WriteOutcome = "created" | "overwritten" | "skipped";

type WriteMode =
  | { action: "create"; path: string }
  | { action: "overwrite"; file: TFile };

interface RunContext {
  reads: ZoteroReadsApi;
  settings: ProfileBindingSettings;
  attachmentFolderCache: Map<string, string>;
  profile: ResolvedProfile;
  outcomes: ExcerptOutcomeScope;
}

export interface ImportNoteOptions {
  reads: ZoteroReadsApi;
  settings: ProfileBindingSettings;
  attachmentFolderCache?: Map<string, string>;
  targetFile?: TFile;
  outcomes?: ExcerptOutcomeScope;
}

interface PrepareExplicitImportOptions {
  reads: ZoteroReadsApi;
  orphanProfile?: ProfileSelector;
}

export type NoteImportError =
  | NoteImportProfileError
  | NoteImportMintError
  | VaultFolderBlockedError
  | ExcerptPrepareError
  | AttachmentFlushError
  | ZoteroFilesError
  | NoteImportParseError
  | Effect.Error<ReturnType<typeof readDisplayRef>>
  | ProfileOperationError
  | VaultError;

export interface PreparedExplicitImport {
  source: "existing" | "parent" | "orphan";
  profile: ResolvedProfile;
  path: string;
  import(
    note: Note,
    options: ImportNoteOptions,
  ): Effect.Effect<WriteOutcome, NoteImportError>;
}

export const NoteParser = Context.Reference<{
  references(html: string, groupID: number | null): NoteReferences;
  annotationKeys(html: string): string[];
  markdown(html: string, deps: ParseNoteDeps): string;
}>("zotlit/obsidian/NoteParser", {
  defaultValue: () => ({
    references: noteReferences,
    annotationKeys: noteAnnotationKeys,
    markdown: (html, deps) => parseNote(TurndownService, html, deps),
  }),
});

export class NoteImporter extends Context.Service<
  NoteImporter,
  {
    prepareExplicitImport(
      note: ChildNote,
      options: PrepareExplicitImportOptions,
    ): Effect.Effect<PreparedExplicitImport, NoteImportError>;
    importNote(
      note: Note,
      options: ImportNoteOptions,
    ): Effect.Effect<WriteOutcome, NoteImportError>;
  }
>()("zotlit/obsidian/NoteImporter") {}

const logged = withLogCategory("note-import", "service");

type NoteImporterServices =
  | AttachmentImport
  | ExcerptPreparation
  | Profile
  | NoteIndex
  | Vault
  | Workspace
  | ZoteroPref;

export const layerNoteImporter = Layer.effect(
  NoteImporter,
  Effect.gen(function* () {
    const writes = yield* Semaphore.make(WRITE_CONCURRENCY);
    const context = yield* Effect.context<NoteImporterServices>();
    const run = <A, E>(effect: Effect.Effect<A, E, NoteImporterServices>) =>
      Effect.provideContext(effect, context);
    const template = yield* Template;
    const ctx = Effect.map(syncTemplate, (templates): Ctx => ({
      templates,
    })).pipe(Effect.provideService(Template, template));
    return NoteImporter.of({
      prepareExplicitImport: Effect.fn("NoteImporter.prepareExplicitImport")(
        function* (note, options) {
          const templates = yield* ctx;
          const prepared = yield* run(
            prepareExplicitImport(templates, note, options),
          );
          return {
            ...prepared,
            import: (current: Note, runOptions: ImportNoteOptions) =>
              writes.withPermits(1)(
                run(prepared.importNow(current, runOptions)),
              ),
          };
        },
      ),
      importNote: Effect.fn("NoteImporter.importNote")(
        function* (note, options) {
          const templates = yield* ctx;
          return yield* writes.withPermits(1)(
            run(doImportNote(templates, note, options)),
          );
        },
      ),
    });
  }),
);

interface Ctx {
  readonly templates: Effect.Success<typeof syncTemplate>;
}

const doImportNote = Effect.fnUntraced(function* (
  ctx: Ctx,
  note: Note,
  options: ImportNoteOptions,
) {
  const { existing, profile } = yield* explicitImportTarget(note, options);
  if (existing)
    return yield* writeScoped(ctx, note, {
      mode: { action: "overwrite", file: existing },
      profile,
      options,
    });
  const folder = yield* ensureImportFolder(
    getProfileBinding(profile.settings, "note.import-folder"),
  );
  return yield* writeScoped(ctx, note, {
    mode: { action: "create", path: yield* mintImportPath(folder, note) },
    profile,
    options,
  });
});

const writeScoped = (
  ctx: Ctx,
  note: Note,
  {
    mode,
    profile,
    options,
  }: { mode: WriteMode; profile: ResolvedProfile; options: ImportNoteOptions },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      return yield* writeNote(ctx, note, {
        mode,
        run: {
          reads: options.reads,
          settings: profile.settings,
          attachmentFolderCache:
            options.attachmentFolderCache ?? new Map<string, string>(),
          profile,
          outcomes: yield* outcomeScope(options.outcomes),
        },
      });
    }),
  );

const prepareExplicitImport = Effect.fnUntraced(function* (
  ctx: Ctx,
  note: ChildNote,
  options: PrepareExplicitImportOptions,
) {
  const { existing, profile, source, sourcePath } = yield* explicitImportTarget(
    note,
    options,
  );
  const { orphanProfile } = options;
  const path =
    existing?.path ??
    (yield* mintImportPath(
      getProfileBinding(profile.settings, "note.import-folder"),
      note,
    ));
  yield* Effect.logDebug("Prepared explicit note import").pipe(
    Effect.annotateLogs({
      indexedKey: note.indexedKey,
      path,
      profile: profile.selector,
    }),
    logged,
  );
  const importNow = Effect.fnUntraced(function* (
    current: Note,
    runOptions: ImportNoteOptions,
  ) {
    const target = yield* explicitImportTarget(current, {
      reads: runOptions.reads,
      orphanProfile,
    });
    if (
      target.source !== source ||
      target.sourcePath !== sourcePath ||
      target.profile.selector !== profile.selector
    ) {
      yield* Effect.logDebug(
        "Explicit note import source changed; skipped",
      ).pipe(
        Effect.annotateLogs({
          indexedKey: current.indexedKey,
          path,
          source,
          currentSource: target.source,
          profile: profile.selector,
          currentProfile: target.profile.selector,
        }),
        logged,
      );
      const skipped: WriteOutcome = "skipped";
      return skipped;
    }
    if (!existing)
      yield* ensureImportFolder(
        getProfileBinding(profile.settings, "note.import-folder"),
      );
    return yield* writeScoped(ctx, current, {
      mode: existing
        ? { action: "overwrite", file: existing }
        : { action: "create", path },
      profile,
      options: runOptions,
    });
  });
  return { source, profile, path, importNow };
});

const explicitImportTarget = Effect.fnUntraced(function* (
  note: ChildNote,
  options: PrepareExplicitImportOptions & { targetFile?: TFile },
) {
  const vault = yield* Vault;
  const noteIndex = yield* NoteIndex;
  const profiles = yield* Profile;
  const existing =
    (options.targetFile
      ? yield* vault.getFileByPath(options.targetFile.path)
      : null) ??
    (yield* noteIndex.getImportedNoteByNoteKey(note.indexedKey))[0];
  const file = existing ?? (yield* parentLiteratureNote(note, options));
  const source: PreparedExplicitImport["source"] = existing
    ? "existing"
    : file
      ? "parent"
      : "orphan";
  if (!file && options.orphanProfile !== undefined) {
    const profile = yield* profiles.resolveProfile(options.orphanProfile);
    if (!profile)
      return yield* NoteImportProfileError.unknown(options.orphanProfile, {
        indexedKey: note.indexedKey,
      });
    return { existing, profile, source, sourcePath: undefined };
  }
  const resolved = yield* profiles.profileOf(file);
  if (!resolved.ok)
    return yield* NoteImportProfileError.unknown(resolved.stamped.stamp, {
      path: file?.path,
      indexedKey: note.indexedKey,
      imported: existing !== undefined,
    });
  return {
    existing,
    profile: resolved.profile,
    source,
    sourcePath: file?.path,
  };
});

const writeNote = Effect.fnUntraced(function* (
  ctx: Ctx,
  note: Note,
  { mode, run }: { mode: WriteMode; run: RunContext },
) {
  const path = mode.action === "create" ? mode.path : mode.file.path;

  const parser = yield* NoteParser;
  let body = "";
  let commitImages: ReturnType<AttachmentImportBatch["commit"]> =
    Effect.succeed(new Map());
  let replaceOldImages: PreparedExcerpts["replaceOldImages"] = Effect.void;
  if (note.note) {
    const html = note.note;
    const batch = yield* (yield* AttachmentImport).prepare(path, {
      folderCache: run.attachmentFolderCache,
    });
    const templateMode = getProfileBinding(
      run.settings,
      "note.import-annotations-as-template",
    );
    const inputs = yield* readParseInputs(run.reads, note, {
      html,
      annotations: templateMode,
    });
    const paths = yield* libraryFilePaths;
    const prepared = yield* (yield* ExcerptPreparation).forNote({
      reads: run.reads,
      notePath: path,
      settings: run.profile.settings,
      previousNote: mode.action === "overwrite" ? mode.file : undefined,
      outcomes: run.outcomes,
    });
    ({ replaceOldImages } = prepared);
    const files = printedZoteroFiles(paths, prepared);
    const sources = inputs.annotations;
    const { templates } = ctx;
    const callouts =
      sources &&
      (yield* renderUntilNoDrafts(
        prepared,
        Effect.try({
          try: () =>
            renderAnnotationSources(sources, {
              template: templates,
              files,
              renderAnnotation: (data) =>
                templates.renderProfileAnnotation(data, {
                  profile: run.profile,
                }),
            }),
          catch: (cause) => NoteImportParseError.make({ cause }),
        }),
      ));
    const unknownImages = new Set<string>();
    body = yield* Effect.try({
      try: () =>
        parser.markdown(html, {
          citedItems: inputs.citedItems,
          groupID: note.groupID,
          attachments: inputs.attachments,
          renderCite: (items) => templates.renderCitation(items, "main"),
          useColoredHighlightSyntax: getProfileBinding(
            run.settings,
            "note.import-colored-highlights",
          ),
          highlightMappings: run.settings["note.import-highlight-mappings"],
          embeddedImage: (attachment) =>
            batch.link(
              noteImageSource(attachment, {
                paths,
                record: inputs.records.get(attachment.indexedKey),
              }),
            )(),
          unknownImage: (key) => unknownImages.add(key),
          renderAnnotationParagraph: callouts && (() => callouts),
        }),
      catch: (cause) => NoteImportParseError.make({ cause }),
    });
    commitImages = Effect.suspend(() =>
      batch.commit([
        ...(files.refused()?.refusals ?? []),
        ...Array.from(unknownImages, (key): ZoteroFileRefusal => ({
          subject: { kind: "file", key, name: key },
          problem: { reason: "missing" },
        })),
      ]),
    );
  }

  const frontmatter: Record<string, unknown> = {
    date: stringifyInstant(note.dateAdded),
  };
  stampNoteIdentity(frontmatter, {
    kind: "imported-note",
    key: note.indexedKey,
  });
  frontmatter[FIELD_ZOTERO_LASTMOD] = stringifyInstant(note.dateModified);
  if (run.profile.stamp !== undefined)
    frontmatter[FIELD_LITERATURE_NOTE_PROFILE] = run.profile.stamp;
  const head = `---\n${stringifyYaml(frontmatter)}---\n`;

  const vault = yield* Vault;
  const alreadyExists = Effect.logWarning(
    "Imported note already exists; skipped",
  ).pipe(Effect.annotateLogs({ path }), logged, Effect.as("skipped" as const));
  return yield* Effect.uninterruptible(
    Effect.gen(function* () {
      if (mode.action === "create" && (yield* vault.getFileByPath(path)))
        return yield* alreadyExists;
      const newUrls = yield* commitImages;
      const content =
        head +
        Array.from(newUrls).reduce(
          (text, [before, now]) => text.replaceAll(before, () => now),
          body,
        );
      let outcome: WriteOutcome;
      if (mode.action === "create") {
        outcome = yield* vault.create(mode.path, content).pipe(
          Effect.as("created" as const),
          Effect.catchTag("FileExists", () => alreadyExists),
        );
      } else {
        yield* processLiveText(mode.file, () => content).pipe(
          Effect.catchTag("LiveTextRewriteFailed", (error) =>
            cannotFail(
              "The overwrite writes the rendered note text, which cannot throw",
              error,
            ),
          ),
        );
        yield* replaceOldImages;
        outcome = "overwritten";
      }

      return outcome;
    }),
  );
});

const parentLiteratureNote = Effect.fnUntraced(function* (
  note: ChildNote,
  options: Pick<ImportNoteOptions, "reads">,
) {
  if (note.parentItemID === null) return undefined;
  const parent = yield* readDisplayRef(options.reads, note.parentItemID);
  if (!parent) return undefined;
  const notes = yield* (yield* NoteIndex).getNotesByItemKey(parent.indexedKey);
  return notes[0];
});

function noteImageSource(
  attachment: Attachment,
  {
    paths,
    record = UNRECORDED_ZOTERO_FILE,
  }: { paths: AttachmentPathContext; record: ZoteroFileRecord | undefined },
): NoteImageSource {
  const { kind: origin } = parseAttachmentPath(
    attachment.path,
    attachment.linkMode,
    attachment.key,
  );
  const known = origin !== "linked-url" && origin !== "unknown";
  const name = attachmentToTemplateData(attachment).filename ?? attachment.key;
  return {
    subject: { kind: "file", key: attachment.indexedKey, name },
    path: known ? attachmentAbsPath(attachment, paths) : null,
    origin: known ? origin : "storage",
    vaultName: `${attachment.key}-${name}`,
    record,
  };
}

interface ParseInputs {
  citedItems: ReadonlyMap<string, Item>;
  attachments: ReadonlyMap<string, Attachment>;
  records: ReadonlyMap<string, ZoteroFileRecord>;
  annotations?: AnnotationSources;
}

const NO_ANNOTATIONS: AnnotationSources = {
  annotations: [],
  attachments: [],
  parentItems: [],
  tagsByItemID: new Map(),
  username: null,
};

const readParseInputs = Effect.fnUntraced(function* (
  reads: ZoteroReadsApi,
  note: Pick<Note, "libraryID" | "groupID">,
  options: { html: string; annotations: boolean },
) {
  const { html } = options;
  const parser = yield* NoteParser;
  const { citedIndexedKeys, attachmentKeys } = parser.references(
    html,
    note.groupID,
  );
  const annotationKeys = options.annotations ? parser.annotationKeys(html) : [];
  const [citedItems, attachments, annotations] = yield* Effect.all(
    [
      citedIndexedKeys.length > 0
        ? reads.ItemsByIndexedKeys({ indexedKeys: citedIndexedKeys })
        : Effect.succeed(new Map<string, Item>()),
      attachmentKeys.length > 0
        ? reads.AttachmentsByKeys({
            libraryID: note.libraryID,
            keys: attachmentKeys,
          })
        : Effect.succeed([]),
      annotationKeys.length > 0
        ? reads.AnnotationSources({
            libraryID: note.libraryID,
            keys: annotationKeys,
          })
        : Effect.succeed(options.annotations ? NO_ANNOTATIONS : undefined),
    ],
    { concurrency: "unbounded" },
  );
  const inputs: ParseInputs = {
    citedItems,
    records: yield* zoteroFileRecords(
      reads,
      attachments.map(({ indexedKey }) => indexedKey),
    ),
    attachments: new Map(attachments.map((a) => [a.key, a])),
    ...(annotations && { annotations }),
  };
  return inputs;
});

export class NoteImportProfileError extends Schema.TaggedError<
  NoteImportProfileError,
  { readonly brand: unique symbol }
>()("NoteImportProfileError", {
  diagnostic: Schema.Struct({
    code: Schema.Literal("unknown-literature-note-profile"),
    hint: Schema.String,
    recovery: Schema.Struct({ action: Schema.Literal("switch-profile") }),
    stamp: Schema.String,
    path: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
    indexedKey: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  }),
  imported: Schema.Boolean,
}) {
  static unknown(
    stamp: string,
    context: { path?: string; indexedKey?: string; imported?: boolean },
  ): NoteImportProfileError {
    const { imported = true, ...diagnosticContext } = context;
    return NoteImportProfileError.make({
      diagnostic: unknownProfileDiagnostic(stamp, diagnosticContext),
      imported,
    });
  }

  override get message(): string {
    const { stamp, path, indexedKey } = this.diagnostic;
    return this.imported
      ? m.notice_imported_note_profile_unknown({
          stamp,
          target: path ?? indexedKey ?? stamp,
        })
      : m.notice_literature_note_profile_unknown({ stamp });
  }
}

export class NoteImportParseError extends Schema.TaggedError<
  NoteImportParseError,
  { readonly brand: unique symbol }
>()("NoteImportParseError", {
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return formatErrorMessage(this.cause);
  }
}

const mintImportPath = Effect.fnUntraced(function* (
  importFolder: string,
  note: Pick<Note, "title" | "indexedKey">,
) {
  const folder = normalizeFolderPath(importFolder);
  const normalized = normalizeFilename(note.title ?? "");
  const base =
    normalized === ""
      ? `zotero_note_${note.indexedKey}`
      : truncateToByteLimit(normalized, MAX_IMPORT_BASE_BYTES);
  const name = `${base}_${randomFilenameId(SUFFIX_LENGTH)}.md`;
  const path = joinFolderPath(folder, name);
  if ((yield* (yield* Vault).getAbstractFileByPath(path)) !== null)
    return yield* NoteImportMintError.make({ path });
  return path;
});

const ensureImportFolder = Effect.fnUntraced(function* (
  importFolderSetting: string,
) {
  const folder = normalizeFolderPath(normalizePath(importFolderSetting));
  yield* ensureVaultFolder(folder);
  return folder;
});

export class NoteImportMintError extends Schema.TaggedError<
  NoteImportMintError,
  { readonly brand: unique symbol }
>()("NoteImportMintError", {
  path: Schema.String,
}) {
  override get message(): string {
    return `Imported note path collided with an existing file: ${this.path}`;
  }
}
