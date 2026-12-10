import { Cause, Effect, FileSystem, Layer, Option, Stream } from "effect";
import { systemError } from "effect/PlatformError";

import { AnnotationNoteActions } from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import { AnnotationViewReveal } from "@zotlit/annotations/obsidian/annot-view/view-reveal.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { ExcerptImageService } from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { AnnotationPopover } from "@zotlit/citations/obsidian/annotation-popover/service.ts";
import { CitationPopover } from "@zotlit/citations/obsidian/citation-popover/service.ts";
import { CitekeyNoteActions } from "@zotlit/citations/obsidian/citekey-editor/note-actions.ts";
import { vaultPresentation } from "@zotlit/citations/obsidian/pandoc/document-presentation.ts";
import { ProfileStyles } from "@zotlit/citations/obsidian/pandoc/profile-styles.ts";
import { BibliographyRender } from "@zotlit/citations/obsidian/pandoc/render-cache.ts";
import { itemWebUrl } from "@zotlit/db";
import { LibraryViewHost } from "@zotlit/library-view/obsidian/library/host-port.ts";
import {
  layerRelease,
  Release,
} from "@zotlit/library-view/obsidian/release/service.ts";
import {
  fileFreeResolvers,
  inertCitationAnswer,
  renderAnnotationCitationWith,
} from "@zotlit/notes/obsidian/note-feature/annotation-citation.ts";
import {
  layerProfile,
  Profile,
} from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import { TemplateWorkbenchLauncher } from "@zotlit/notes/obsidian/template/workbench-launcher.ts";
import { layerRequestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { VaultDiskOption } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { layerVaultFileSystem } from "@zotlit/obsidian-kit/vault-file-system.ts";
import {
  layerZoteroHttp,
  ZoteroHttp,
} from "@zotlit/plugin-kernel/zotero-http.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LocalServer } from "@zotlit/plugin-services/core/local-server/service.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { SearchComponent } from "@zotlit/plugin-services/obsidian/item-lookup/search-component.ts";
import { layerLibrarySourceSearchComponent } from "@zotlit/plugin-services/obsidian/library-source/search-component.ts";
import {
  formatSyncTime,
  statusText,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { serviceGroup } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { AnnotationViewLink } from "@zotlit/query-views/obsidian/annot-view/annotation-view-link.ts";
import {
  LiteratureNoteNavigation,
  NoteReplacedKeys,
} from "@zotlit/query-views/obsidian/query-view/note-ports.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import { sha256Hex } from "@zotlit/zotero-reads/worker/snapshot/sha256.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

const held = <A>(value: A): Stream.Stream<A> =>
  Stream.concat(Stream.succeed(value), Stream.never);

const DESKTOP_ONLY = "Available only in the Obsidian desktop app";

const prefSnapshot: ZoteroPrefSnapshot = {
  state: "ready",
  prefs: new Map(),
  resolvedProfileDir: null,
  profileDirOverride: null,
  dataDirOverride: null,
  dataDir: "",
  databasePath: "",
  sourceId: null,
  acceptedSourceIds: [],
  baseAttachmentPath: null,
  httpPort: null,
};

export const mobileStandIns = [
  serviceGroup(
    "SearchComponent",
    { provides: [SearchComponent], requires: [LibrarySource] },
    layerLibrarySourceSearchComponent,
  ),
  serviceGroup(
    "FileSystem",
    { provides: [FileSystem.FileSystem] },
    layerVaultFileSystem,
  ),
  serviceGroup(
    "VaultDisk",
    { provides: [VaultDiskOption] },
    Layer.succeed(VaultDiskOption, Option.none()),
  ),
  serviceGroup(
    "ZoteroPref",
    { provides: [ZoteroPref] },
    Layer.succeed(
      ZoteroPref,
      ZoteroPref.of({
        current: Effect.succeed(prefSnapshot),
        changes: held(prefSnapshot),
        get: Effect.fn("ZoteroPref.get")(() => Effect.undefined),
        setProfileDir: Effect.fn("ZoteroPref.setProfileDir")(() => Effect.void),
        setDataDir: Effect.fn("ZoteroPref.setDataDir")(() => Effect.void),
        companionInstalled: Effect.succeed(false),
        listProfiles: Effect.succeed([]),
        profilesRoot: Effect.fail(
          systemError({
            _tag: "NotFound",
            module: "ZoteroPref",
            method: "profilesRoot",
            description: DESKTOP_ONLY,
          }),
        ),
      }),
    ),
  ),
  serviceGroup(
    "ZoteroHttp",
    { provides: [ZoteroHttp] },
    layerZoteroHttp.pipe(Layer.provide(layerRequestUrlHttpClient)),
  ),
  serviceGroup(
    "LocalServer",
    { provides: [LocalServer] },
    Layer.succeed(
      LocalServer,
      LocalServer.of({
        available: Effect.succeed(false),
        availableChanges: held(false),
        effectivePort: Effect.succeed(null),
        effectivePortChanges: held(null),
        readerTarget: Effect.succeed(null),
        readerTargetChanges: held(null),
        readerClosed: Effect.succeed(true),
        readerClosedChanges: held(true),
        updateManyRequests: Stream.never,
        importNotesRequests: Stream.never,
      }),
    ),
  ),
  serviceGroup(
    "ExcerptImageService",
    { provides: [ExcerptImageService] },
    Layer.succeed(
      ExcerptImageService,
      ExcerptImageService.of({
        resolve: Effect.fn("ExcerptImageService.resolve")(() =>
          Effect.succeed({ kind: "unavailable" } as const),
        ),
        stored: Effect.fn("ExcerptImageService.stored")(() =>
          Effect.succeed(null),
        ),
        key: Effect.fn("ExcerptImageService.key")(() => Effect.succeed("")),
        operation: Effect.fn("ExcerptImageService.operation")(() =>
          Effect.succeed({
            resolve: Effect.fn("ExcerptImageOperation.resolve")(() =>
              Effect.succeed({ kind: "unavailable" } as const),
            ),
          }),
        ),
        clear: Effect.void,
        rendererDiagnostics: undefined,
        queueDiagnostics: {
          admitted: 0,
          rendering: 0,
          queued: 0,
          checking: 0,
          awaiting: 0,
        },
      }),
    ),
  ),
  serviceGroup(
    "AnnotationNoteActions",
    { provides: [AnnotationNoteActions], requires: [Template, ZoteroReads] },
    Layer.effect(
      AnnotationNoteActions,
      Effect.map(Effect.context<Template | ZoteroReads>(), (context) =>
        AnnotationNoteActions.of({
          citation: Effect.fn("AnnotationNoteActions.citation")((key) =>
            inertCitationAnswer(
              renderAnnotationCitationWith(key, fileFreeResolvers),
            ).pipe(Effect.provideContext(context)),
          ),
          insert: Effect.fn("AnnotationNoteActions.insert")(() =>
            Effect.succeed({ kind: "unavailable" } as const),
          ),
        }),
      ),
    ),
  ),
  serviceGroup(
    "LiteratureNoteNavigation",
    { provides: [LiteratureNoteNavigation] },
    Layer.effect(
      LiteratureNoteNavigation,
      Effect.map(Workspace, (workspace) =>
        LiteratureNoteNavigation.of({
          open: Effect.fn("LiteratureNoteNavigation.open")((note, newLeaf) =>
            workspace.openLinkText(note.path, "", { newLeaf }),
          ),
          openItem: Effect.fn("LiteratureNoteNavigation.openItem")(
            function* (indexedKey, newLeaf) {
              const index = yield* NoteIndex;
              yield* index.whenIndexed;
              const [note] = yield* index.getNotesByItemKey(indexedKey);
              if (note)
                yield* workspace.openLinkText(note.path, "", { newLeaf });
              else
                yield* Notifier.use((notifier) =>
                  notifier.show(m.notice_note_creation_desktop_only()),
                );
            },
          ),
          create: Option.none(),
        }),
      ),
    ),
  ),
  serviceGroup(
    "NoteReplacedKeys",
    { provides: [NoteReplacedKeys] },
    Layer.succeed(
      NoteReplacedKeys,
      NoteReplacedKeys.of({
        replacedKeys: Effect.fn("NoteReplacedKeys.replacedKeys")(() =>
          Effect.succeed(new Set<string>()),
        ),
      }),
    ),
  ),
  serviceGroup(
    "AnnotationViewLink",
    { provides: [AnnotationViewLink] },
    Layer.succeed(
      AnnotationViewLink,
      AnnotationViewLink.of({ showItem: Option.none() }),
    ),
  ),
  serviceGroup(
    "AnnotationViewReveal",
    { provides: [AnnotationViewReveal] },
    Layer.succeed(
      AnnotationViewReveal,
      AnnotationViewReveal.of({
        cardShown: () => false,
        revealAnnotation: () => {},
      }),
    ),
  ),
  serviceGroup(
    "TargetOpener",
    { provides: [TargetOpener], requires: [LibrarySource] },
    Layer.effect(
      TargetOpener,
      Effect.gen(function* () {
        const notifier = yield* Notifier;
        const source = yield* LibrarySource;
        const username = source.reads.SourceIdentity({}).pipe(
          Effect.map((identity) =>
            identity.kind === "web-api" ? identity.username : null,
          ),
          Effect.orElseSucceed(() => null),
        );
        return TargetOpener.of({
          open: Effect.fn("TargetOpener.open")(function* (target) {
            const attachment = parseIndexedKey(target.attachmentKey);
            if (attachment === null) return { kind: "unknown" } as const;
            const url = itemWebUrl(
              attachment.key,
              attachment.groupID,
              attachment.groupID === null ? yield* username : null,
            );
            const title = m.notice_open_mobile_unsupported();
            yield* notifier.show(
              url === null
                ? title
                : {
                    title,
                    actions: [
                      {
                        label: m.notice_open_mobile_web_action(),
                        run: () => {
                          window.open(url);
                        },
                      },
                    ],
                  },
            );
            return { kind: "failed" } as const;
          }),
          follow: Effect.fn("TargetOpener.follow")(() => Effect.succeed(null)),
        });
      }),
    ),
  ),
  serviceGroup(
    "BibliographyRender",
    { provides: [BibliographyRender], requires: [ProfileStyles] },
    Layer.effect(
      BibliographyRender,
      Effect.gen(function* () {
        const settings = yield* PluginSettings;
        const profiles = yield* ProfileStyles;
        const current = yield* settings.current;
        const state = {
          vaultPresentation: vaultPresentation(current, profiles),
          missingStyle: null,
        };
        const unavailable = Effect.succeed({
          kind: "unavailable",
          reason: "engine-absent",
        } as const);
        return BibliographyRender.of({
          state: Effect.succeed(state),
          changes: held(state),
          events: Stream.never,
          render: Effect.fn("BibliographyRender.render")(() => unavailable),
          renderCitations: Effect.fn("BibliographyRender.renderCitations")(
            () => unavailable,
          ),
          readBibliography: Effect.fn("BibliographyRender.readBibliography")(
            () => Effect.succeed(null),
          ),
          readCitations: Effect.fn("BibliographyRender.readCitations")(() =>
            Effect.succeed(null),
          ),
        });
      }),
    ),
  ),
  serviceGroup(
    "CitationPopover",
    { provides: [CitationPopover] },
    Layer.succeed(
      CitationPopover,
      CitationPopover.of({
        show: Effect.fn("CitationPopover.show")(() => Effect.void),
        showWork: Effect.fn("CitationPopover.showWork")(() => Effect.void),
        hide: Effect.fn("CitationPopover.hide")(() => Effect.void),
      }),
    ),
  ),
  serviceGroup(
    "AnnotationPopover",
    { provides: [AnnotationPopover] },
    Layer.succeed(
      AnnotationPopover,
      AnnotationPopover.of({
        show: Effect.fn("AnnotationPopover.show")(() => Effect.void),
      }),
    ),
  ),
  serviceGroup(
    "CitekeyNoteActions",
    { provides: [CitekeyNoteActions] },
    Layer.effect(
      CitekeyNoteActions,
      Effect.map(Notifier, (notifier) =>
        CitekeyNoteActions.of({
          pickExisting: (notes) => notes[0],
          create: Effect.fn("CitekeyNoteActions.create")(() =>
            notifier
              .show(m.notice_note_creation_desktop_only())
              .pipe(Effect.as(null)),
          ),
        }),
      ),
    ),
  ),
  serviceGroup(
    "Profile",
    { provides: [Profile], requires: [NoteIndex, Template] },
    layerProfile(sha256Hex),
  ),
  serviceGroup(
    "TemplateWorkbenchLauncher",
    { provides: [TemplateWorkbenchLauncher] },
    Layer.effect(
      TemplateWorkbenchLauncher,
      Effect.map(Workspace, (workspace) =>
        TemplateWorkbenchLauncher.of({
          open: Effect.fn("TemplateWorkbenchLauncher.open")(function* (file) {
            const leaf = yield* workspace.getLeaf("tab");
            yield* Effect.tryPromise({
              try: () => leaf.openFile(file),
              catch: (cause) => new Cause.UnknownError(cause),
            });
          }),
        }),
      ),
    ),
  ),
  serviceGroup(
    "Release",
    { provides: [Release] },
    Layer.unwrap(
      Effect.map(PluginHost, (host) =>
        layerRelease({ version: host.manifest.version }),
      ),
    ),
  ),
  serviceGroup(
    "LibraryViewHost",
    { provides: [LibraryViewHost], requires: [LibrarySource] },
    Layer.effect(
      LibraryViewHost,
      Effect.map(LibrarySource, (source) =>
        LibraryViewHost.of({
          welcome: Option.none(),
          recovery: {
            kind: "online-library",
            status: Stream.map(source.viewChanges, ({ status }) =>
              statusText(status, formatSyncTime),
            ),
          },
        }),
      ),
    ),
  ),
];
