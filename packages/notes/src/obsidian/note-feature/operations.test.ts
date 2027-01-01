import type { NoteFeatureSources } from "#__fixtures__/note-feature/note-feature.ts";
import type { PlanningSources } from "#__fixtures__/note-feature/planning-context.ts";
import type { ProfileFixtureSettings as Settings } from "#__fixtures__/profile/reader.ts";
import type { NoteCitations } from "#desktop/note-feature/citations-handle.ts";
import type { NoteFeatureHandle } from "#desktop/note-feature/handle.ts";
import type { ResolvedLiteratureNoteProfileBindings } from "#obsidian/profile/bindings.ts";
import type { ResolvedLiteratureNoteTemplate } from "#obsidian/template/service.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Cause, DateTime, Effect, Exit, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
  FileSystemAdapter,
  getFrontMatterInfo,
  stringifyYaml,
  TFile,
  TFolder,
} from "obsidian";
import { afterAll, afterEach, describe, expect, vi } from "vitest";

import { NodeExcerptImageFixture as ExcerptImageService } from "@zotlit/annotations/__fixtures__/excerpt-image/node-service.ts";
import { availableOutcome } from "@zotlit/annotations/__fixtures__/excerpt-image/outcome.ts";
import {
  redPng,
  bluePng,
  corruptPng,
} from "@zotlit/annotations/__fixtures__/excerpt-image/png.ts";
import { excerptReuseProbe } from "@zotlit/annotations/__fixtures__/excerpt-image/reuse.ts";
import { PNG_FORMAT } from "@zotlit/annotations/core/excerpt-image/format.ts";
import {
  makePublicationGate,
  materializeExcerpt,
} from "@zotlit/annotations/desktop/excerpt-image/materialize.ts";
import type { ExcerptSummary } from "@zotlit/annotations/obsidian/excerpt-image/contract.ts";
import { ExcerptOutcomeScope } from "@zotlit/annotations/obsidian/excerpt-image/outcome-scope.ts";
import type {
  ExcerptOutcome,
  ExcerptRequest,
} from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { resolveVenue } from "@zotlit/db";
import type { Item, NoteTemplateContext } from "@zotlit/db";
import { createFixtureSchema, rowInstant } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import type { BaseItem } from "@zotlit/db/__fixtures__/internals";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { itemBaseFields } from "@zotlit/db/item-fixture";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import type { ObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import { obsidianLinks } from "@zotlit/obsidian-kit/__fixtures__/obsidian-links.ts";
import { parseFrontMatter } from "@zotlit/obsidian-kit/live-text.ts";
import type { LinkFormat } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import {
  FIELD_CITATION_STYLE,
  FIELD_CITEKEY,
  FIELD_LITERATURE_NOTE_PROFILE,
  FIELD_ZOTERO_KEY,
} from "@zotlit/plugin-kernel/constants.ts";
import { subscribe } from "@zotlit/plugin-kernel/effect-stream.ts";
import { VaultError } from "@zotlit/plugin-kernel/vault-errors.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { AttachmentCopyError } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import type {
  AttachmentSource,
  SourceOrigin,
} from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import { layerVaultDiskOver } from "@zotlit/plugin-shell/desktop/__fixtures__/vault-disk.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import {
  anyOf,
  anyString,
  objectContaining,
  stringContaining,
} from "@zotlit/shared/__fixtures__/matchers";
import { cannotFail } from "@zotlit/shared/cannot-fail";
import { filenameSuffix, TemplateEngine } from "@zotlit/templates";
import { MissingTemplateError, TemplateFacade } from "@zotlit/templates/facade";
import { compileFrontmatterFields } from "@zotlit/templates/frontmatter";
import type {
  CompiledFrontmatterField,
  CompiledManagedFrontmatter,
} from "@zotlit/templates/frontmatter";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import { createLiquidEngine } from "@zotlit/templates/liquid";
import {
  formatManagedRegion,
  MARKER_END,
  MARKER_START,
} from "@zotlit/templates/obsidian";
import {
  ATTACHMENT_TYPE_ID,
  inProcessReadsService,
  seedWorksSql,
  sharedClientOpener,
  worksSql,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import {
  MY_LIBRARY_SCOPE,
  resolveLibraryScope,
} from "@zotlit/zotero-reads/contract/library-scope.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { ItemFields } from "@zotlit/zotero-types";

import { plainNoteError } from "./errors.ts";
import { eventPayloads, NoteFeature } from "./service.ts";
import type { UpdateScope } from "./types.ts";
import type { NoteFeaturePayloads, WriteNoteUpdateOptions } from "./types.ts";

import { hostAppParts } from "#__fixtures__/host-app.ts";
import {
  noteFeatureHandle,
  noteFeatureServices,
} from "#__fixtures__/note-feature/note-feature.ts";
import { unimplementedProfileDialogServices } from "#__fixtures__/profile/dialogs.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults as settingsDefaults } from "#__fixtures__/settings.ts";
import { InertTemplateError } from "#core/template/errors.ts";
import { previewData, previewNote } from "#obsidian/profile/dialogs.ts";
import { Template } from "#obsidian/template/service.ts";
type TestDeps = Omit<NoteFeatureSources, "profile" | "zoteroReads"> & {
  bridge?: {
    runSync: typeof Effect.runSync;
    runPromise: typeof Effect.runPromise;
    runPromiseExit: typeof Effect.runPromiseExit;
  };
  citations?: NoteCitations;
  profile?: PlanningSources["profile"];
  db: { client: NodeDatabaseClient };
  zoteroReads: PlanningSources["zoteroReads"];
};
function createNoteFeature(deps: TestDeps) {
  const profile =
    deps.profile ??
    profileReader(
      () => Effect.runSync(deps.settings.current) ?? settingsDefaults,
      deps.app.metadataCache,
    );
  const { handle, runtime, service } = noteFeatureHandle(
    {
      ...deps,
      profile,
      get template() {
        return deps.template;
      },
      get noteIndex() {
        return deps.noteIndex;
      },
      get settings() {
        return deps.settings;
      },
      get zoteroPref() {
        return deps.zoteroPref;
      },
      get attachmentImport() {
        return deps.attachmentImport;
      },
      get excerptImages() {
        return deps.excerptImages;
      },
      get zoteroReads() {
        return deps.zoteroReads;
      },
    },
    caseFixtures,
    { citations: deps.citations },
  );
  const know = (item: Item) => seedItem(deps.db.client, item);
  return {
    ...handle,
    service,
    on: <K extends keyof NoteFeaturePayloads>(
      event: K,
      cb: (payload: NoteFeaturePayloads[K]) => void,
    ) => subscribe(runtime, eventPayloads(service.changes, event), cb),
    createNote: (...args: Parameters<NoteFeatureHandle["createNote"]>) => {
      know(args[0]);
      return handle.createNote(...args);
    },
    forkCreateNote: (item: Item) => {
      know(item);
      return runtime.runFork(
        Effect.flatMap(NoteFeature, (service) => service.createNote(item)),
      );
    },
    createNoteAt: (
      item: Item,
      options: Parameters<NoteFeatureHandle["createNote"]>[1],
      millis: number,
    ) => {
      know(item);
      return runtime.runPromise(
        TestClock.setTime(millis).pipe(
          Effect.andThen(
            Effect.flatMap(NoteFeature, (service) =>
              service.createNote(item, options),
            ),
          ),
          Effect.provide(TestClock.layer()),
        ),
      );
    },
    interrupt: (fiber: Fiber.Fiber<unknown, unknown>) =>
      runtime.runPromise(Fiber.interrupt(fiber)),
    reportExcerptImages: (summary: ExcerptSummary) =>
      runtime.runSync(
        Effect.flatMap(NoteFeature, (service) =>
          service.reportExcerptImages(summary),
        ),
      ),
    writeNoteUpdate: (file: TFile, options: WriteNoteUpdateOptions) =>
      runtime
        .runPromise(
          Effect.flatMap(NoteFeature, (service) =>
            service.writeNoteUpdate(file, options),
          ),
        )
        .catch((error: unknown) => {
          throw plainNoteError(error);
        }),
    writeNoteUpdateExit: (file: TFile, options: WriteNoteUpdateOptions) =>
      runtime.runPromiseExit(
        Effect.flatMap(NoteFeature, (service) =>
          service.writeNoteUpdate(file, options),
        ),
      ),
  };
}

const blockedDecide = (
  path: string,
  origin: SourceOrigin,
): AttachmentSource => ({
  approved: false,
  path,
  origin,
  reason: "no-trusted-root",
});

const blockedAttachmentImport: NoteFeatureSources["attachmentImport"] = {
  prepare: () =>
    Effect.succeed({
      decide: blockedDecide,
      resolveLink: () => () => "",
      flush: Effect.succeed({
        copied: 0,
        skipped: 0,
        missing: 0,
        blocked: 0,
        refused: 0,
      }),
      discard: Effect.void,
    }),
};

const REVERSING_PROFILE = `---
id: books
name: Books
version: 1.0.0
contract: 5
language: eta
filename: <%= zt.tags.reverse().map((tag) => tag.name).join(" ") %>
---
<%= zt.tags.reverse().map((tag) => tag.name).join(" ") %>
--- zotlit:annotation ---
`;

describe("Profile source selection", () => {
  it.effect(
    "reserves batch filename suffixes before creation so two rows have distinct exact paths",
    () =>
      Effect.gen(function* () {
        const id = "Bk3Qn7XvT2Lp" as ProfileId;
        const { deps } = makeUpdateHarness({
          content: "",
          settings: {
            profiles: [
              {
                id,
                label: "Reading",
                document: "reading.md",
                bindings: { "note.literature-folder": "Reading" },
              },
            ],
          },
        });
        const app = makeApp();
        deps.app = app;
        deps.template = {
          ...makeTemplate(),
          getLiteratureNoteTemplate: () =>
            makeDocumentTemplate({
              filename: `Paper${filenameSuffix()}`,
              createBody: "Body",
            }),
        };
        const feature = createNoteFeature(deps);
        const items = [
          makeItem({
            itemID: 1,
            key: "ABCD2345",
            indexedKey: "ABCD2345",
            title: "One",
            citationKey: null,
          }),
          makeItem({
            itemID: 2,
            key: "EFGH6789",
            indexedKey: "EFGH6789",
            title: "Two",
            citationKey: null,
          }),
        ];
        items.forEach((item) => seedItem(deps.db.client, item));
        const plans = yield* feature.service.planCreations(
          items.map((item) => item.indexedKey),
        );
        const first = plans
          .get(items[0]!.indexedKey)!
          .previews.find((plan) => plan.selector === id)!;
        const second = plans
          .get(items[1]!.indexedKey)!
          .previews.find((plan) => plan.selector === id)!;
        expect(first.path).toBe("Reading/Paper.md");
        expect(second.path).not.toBe(first.path);
        expect(app.vault.create).not.toHaveBeenCalled();
        const createResult = yield* first.create();
        expect(createdFile(createResult).path).toBe(first.path);
        const secondCreated = yield* second.create();
        expect(createdFile(secondCreated).path).toBe(second.path);
      }),
  );

  it.effect(
    "previews the draft stamp and document Properties, then creates at the same suffixed path",
    () =>
      Effect.gen(function* () {
        const id = "Bk3Qn7XvT2Lp" as ProfileId;
        const { deps } = makeUpdateHarness({
          content: "",
          settings: {
            profiles: [
              {
                id,
                label: "Reading",
                document: "reading.md",
                bindings: { "note.literature-folder": "Reading" },
              },
            ],
          },
        });
        const app = makeApp();
        deps.app = app;
        const prepareImages = vi.fn(() => ({
          annotationImageLink: () => null,
          hasDraft: () => false,
          prepare: Effect.void,
          summary: () => ({ zotero: 0, unchecked: 0, unavailable: 0 }),
        }));
        deps.excerptImages = prepareImages;
        const document = makeDocumentTemplate({
          filename: `Paper${filenameSuffix()}`,
          createBody: "# A Study",
          frontmatter: compileDocumentFrontmatter([
            { key: "topic", merge: "replace", value: "Research" },
          ]),
        });
        deps.template = {
          ...makeTemplate(),
          getLiteratureNoteTemplate: () => document,
        };
        yield* Effect.promise(() =>
          app.vault.create("Reading/Paper.md", "Occupied"),
        );
        const feature = createNoteFeature(deps);
        const preview = yield* feature.service.prepareProfileNote({
          profile: profileReader(
            deps.bridge!.runSync(deps.settings.current),
          ).resolveProfile(id)!,
          document,
          note: updateContext(),
          filename: {},
        });
        expect(preview.path).not.toBe("Reading/Paper.md");
        expect(preview.properties).toEqual({
          "zotero-key": "ABC23456",
          "zotlit-profile": "Reading (Bk3Qn7XvT2Lp)",
          topic: "Research",
        });
        expect(preview.body).toBe("# A Study");
        expect(prepareImages).not.toHaveBeenCalled();
        expect(app.vault.create).toHaveBeenCalledTimes(1);
        const createResult = yield* preview.create;
        const file = createdFile(createResult);
        expect(file.path).toBe(preview.path);
        expect(app.vault.contents.get("Reading/Paper.md")).toBe("Occupied");
      }),
  );

  it.effect.each([
    { when: "first shows", draws: 1, selected: "ABC23456" },
    { when: "draws again", draws: 2, selected: "ABC23456" },
    { when: "has no selected item and draws again", draws: 2 },
  ])(
    "shows the note that a create writes when the create dialog $when a template that reverses a list in place",
    ({ draws, selected }) =>
      Effect.gen(function* () {
        const id = "Bk3Qn7XvT2Lp" as ProfileId;
        const { deps } = makeUpdateHarness({
          content: "",
          settings: {
            profiles: [{ id, label: "Reading", document: "reading.md" }],
          },
        });
        const app = makeApp();
        deps.app = app;
        deps.db.client.sqlite.exec(`
          insert into tags (tagID, name) values (1, 'alpha'), (2, 'beta');
          insert into itemTags (itemID, tagID, type) values (1, 1, 0), (1, 2, 0);
        `);
        const engine = new TemplateFacade({
          javascript: grantJavaScriptTemplates(),
        });
        const parsed = engine.parseLiteratureNoteTemplate(REVERSING_PROFILE);
        const document: ResolvedLiteratureNoteTemplate = {
          ...makeDocumentTemplate(),
          manifest: parsed.manifest,
          renderForCreate: (data) =>
            engine.renderLiteratureNoteTemplateForCreate(parsed, data),
          renderFilename: (data) =>
            engine.renderLiteratureNoteTemplateFilename(parsed, data),
        };
        deps.template = {
          ...makeTemplate(),
          frontmatterFields: compileFrontmatterFields(
            [
              {
                key: "topic",
                expr: "zt.tags[0].name",
                merge: "replace",
                language: "liquid",
              },
            ],
            {
              liquid: createLiquidEngine(),
              javascript: grantJavaScriptTemplates(),
            },
          ).compiled,
          getLiteratureNoteTemplate: () => document,
        };
        const settings = yield* deps.settings.current;
        const profile = profileReader(settings);
        const feature = createNoteFeature(deps);
        const preview = yield* Effect.gen(function* () {
          const data = yield* previewData(selected);
          const previews = yield* Effect.replicateEffect(
            previewNote(data!, profile.resolveProfile(id)!, REVERSING_PROFILE),
            draws,
          );
          return previews.at(-1)!;
        }).pipe(
          Effect.provide([
            unimplementedProfileDialogServices,
            noteFeatureServices({ ...deps, profile }),
            Layer.mock(Template)({
              prepareLiteratureNoteTemplateSource: () =>
                Effect.succeed(document),
            }),
            Layer.mock(LibraryScope)({
              resolveLibraries: (libraries) =>
                Effect.sync(() =>
                  resolveLibraryScope(libraries, MY_LIBRARY_SCOPE),
                ),
            }),
            Layer.succeed(NoteFeature, feature.service),
          ]),
        );
        const created = yield* preview.create;
        const { path } = createdFile(created);

        expect(path).toMatch(/beta alpha\.md$/);
        expect(preview.path).toBe(path);
        expect(preview.body).toContain("beta alpha");
        expect(
          `---\n${stringifyYaml(preview.properties)}---\n${preview.body}`,
        ).toBe(app.host.text(path));
      }),
  );

  describe("with inert global Managed Frontmatter fields", () => {
    const inert = InertTemplateError.make({ message: "Inert global fields" });
    const previewWith = (
      frontmatter: CompiledManagedFrontmatter | undefined,
    ) => {
      const id = "Bk3Qn7XvT2Lp" as ProfileId;
      const { deps } = makeUpdateHarness({
        content: "",
        settings: {
          profiles: [{ id, label: "Reading", document: "reading.md" }],
        },
      });
      const document = makeDocumentTemplate({ frontmatter });
      deps.template = {
        ...makeTemplate(),
        get frontmatterFields(): never {
          throw inert;
        },
        getLiteratureNoteTemplate: () => document,
      };
      const feature = createNoteFeature(deps);
      return feature.service.prepareProfileNote({
        profile: profileReader(
          deps.bridge!.runSync(deps.settings.current),
        ).resolveProfile(id)!,
        document,
        note: updateContext(),
        filename: {},
      });
    };

    it.effect("previews a document with its own Managed Frontmatter", () =>
      Effect.gen(function* () {
        const preview = yield* previewWith(
          compileDocumentFrontmatter([
            { key: "topic", merge: "replace", value: "Research" },
          ]),
        );
        expect(preview.properties).toMatchObject({ topic: "Research" });
      }),
    );

    it.effect(
      "refuses a legacy document, which composes the global fields",
      () =>
        Effect.gen(function* () {
          const exit = yield* Effect.exit(previewWith(undefined));
          expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(inert);
        }),
    );
  });

  it.effect(
    "keeps the preview's random suffix and refuses when another file takes that path",
    () =>
      Effect.gen(function* () {
        const { deps } = makeUpdateHarness({ content: "" });
        const app = makeApp();
        deps.app = app;
        deps.template = {
          ...makeTemplate(),
          renderFilename: () => `Root${filenameSuffix()}`,
        };
        yield* Effect.promise(() =>
          app.vault.create("Literature/Root.md", "Occupied"),
        );
        const feature = createNoteFeature(deps);
        const item = makeCreateGateItem();
        seedItem(deps.db.client, item);
        const [preview] = (yield* feature.service.planCreations([
          item.indexedKey,
        ])).get(item.indexedKey)!.previews;
        expect(preview!.path).not.toBe("Literature/Root.md");
        const createResult = yield* preview!.create();
        const created = createdFile(createResult);
        expect(created.path).toBe(preview!.path);
        expect(app.vault.contents.get("Literature/Root.md")).toBe("Occupied");

        const otherItem = {
          ...makeCreateGateItem(),
          key: "PAPER234",
          indexedKey: "PAPER234",
        };
        seedItem(deps.db.client, otherItem);
        const [second] = (yield* feature.service.planCreations([
          otherItem.indexedKey,
        ])).get(otherItem.indexedKey)!.previews;
        yield* Effect.promise(() =>
          app.vault.create(second!.path!, "Arrived after preview"),
        );
        const error = yield* Effect.flip(second!.create());
        expect(error).toMatchObject({
          _tag: "FileExists",
          path: second!.path,
        });
        expect(app.vault.contents.get(second!.path!)).toBe(
          "Arrived after preview",
        );
      }),
  );

  it.effect(
    "keeps usable Profiles available when another Profile's filename cannot render",
    () =>
      Effect.gen(function* () {
        const books = "Bk3Qn7XvT2Lp" as ProfileId;
        const { deps } = makeUpdateHarness({
          content: "",
          settings: {
            profiles: [{ id: books, label: "Books", document: "books.md" }],
          },
        });
        deps.template = {
          ...makeTemplate(),
          getLiteratureNoteTemplate: () =>
            makeDocumentTemplate({ filename: "" }),
        };
        const item = makeCreateGateItem();
        seedItem(deps.db.client, item);
        const profiles = (yield* createNoteFeature(deps).service.planCreations([
          item.indexedKey,
        ])).get(item.indexedKey)!.previews;
        expect(profiles).toMatchObject([
          { selector: "default", path: "Literature/Root.md" },
          {
            selector: books,
            path: undefined,
            unavailable: anyString,
          },
        ]);
      }),
  );
  it.effect(
    "prepares each Profile's effective folder and filename and creates at the displayed path",
    () =>
      Effect.gen(function* () {
        const books = "Bk3Qn7XvT2Lp" as ProfileId;
        const item = makeCreateGateItem();
        const { deps } = makeUpdateHarness({
          content: "",
          settings: {
            profiles: [
              {
                id: books,
                label: "Books",
                document: "books.md",
                bindings: {
                  "note.literature-folder": "Reading",
                  "citation.references-style": "apa",
                },
              },
            ],
          },
        });
        const app = makeApp();
        app.metadataCache.hold();
        deps.app = app;
        const document = makeDocumentTemplate({ filename: "Shelf/Root" });
        deps.template = {
          ...makeTemplate(),
          getLiteratureNoteTemplate: (reference) =>
            reference === "books.md" ? document : undefined,
        };
        const feature = createNoteFeature(deps);
        using update = vi.spyOn(deps.settings, "update");
        seedItem(deps.db.client, item);
        const profiles = (yield* feature.service.planCreations([
          item.indexedKey,
        ])).get(item.indexedKey)!.previews;
        expect(
          profiles.map(
            ({ selector, folder, citationStyle, document, path }) => ({
              selector,
              folder,
              citationStyle,
              document,
              path,
            }),
          ),
        ).toEqual([
          {
            selector: "default",
            folder: "Literature",
            citationStyle: null,
            document: undefined,
            path: "Literature/Root.md",
          },
          {
            selector: books,
            folder: "Reading",
            citationStyle: "apa",
            document: "books.md",
            path: "Reading/Shelf/Root.md",
          },
        ]);
        const result = yield* profiles[1]!.create();
        expect(result).toMatchObject({
          outcome: "created",
          file: { path: "Reading/Shelf/Root.md" },
        });
        expect(update).not.toHaveBeenCalled();
        const createResult = yield* profiles[1]!.create();
        expect(createResult).toMatchObject({
          outcome: "refused",
          diagnostic: { code: "literature-note-exists" },
        });
        const creationProfile = yield* feature.service.resolveCreationProfile();
        expect(creationProfile).toEqual({
          selector: "default",
          source: "bound",
          shouldAsk: true,
        });
        expect(update).not.toHaveBeenCalled();
      }),
  );
});

const REVERSED_IMAGES =
  "<% for (const a of zt.annotations.reverse()) { %><%= a.key %> <%= embed(a.imgLink) %>\n<% } %>";

const INK_IMAGES =
  '<% for (const a of zt.annotations) if (a.type === "ink") { %><%= embed(a.imgLink) %>\\n<% } %>';

describe("createNote", () => {
  const excerptModes = [
    "valid",
    "fallback",
    "unchecked",
    "unavailable",
    "partial",
    "disabled",
    "unused",
    "chosen",
    "reversed",
    "collected",
    "refresh",
    "overwrite",
    "retain",
    "retain-corrupt-fallback",
    "retain-disabled",
    "retain-throw",
    "retain-write",
    "retain-link",
    "retain-stale",
    "retain-replaced",
    "reject-truncated",
    "reject-idat",
  ] as const;
  type ExcerptMode = (typeof excerptModes)[number];
  const noteTemplates: Partial<Record<ExcerptMode, string>> = {
    unused: "Text only",
    chosen: `${INK_IMAGES}End of note`,
    reversed: REVERSED_IMAGES,
  };

  async function createExcerptNote(
    mode: ExcerptMode,
    cleanup: AsyncDisposableStack,
  ) {
    const parent = join(
      await getWorkspaceRoot(import.meta.dirname),
      ".scratch/excerpt-note-tests",
    );
    await mkdir(parent, { recursive: true });
    const root = await mkdtemp(`${parent}/vault-`);
    cleanup.defer(() => rm(root, { recursive: true, force: true }));
    const { deps } = makeUpdateHarness({
      content: "",
      settings: {
        "attachment.import": mode !== "disabled",
        "attachment.folder-path": "Images",
      },
    });
    const client = deps.db.client;
    const state = { leaseReleased: false };
    const zoteroReads = deps.zoteroReads;
    deps.zoteroReads = {
      reads: zoteroReads.reads,
      snapshot: zoteroReads.snapshot.pipe(
        Effect.tap(() =>
          Effect.addFinalizer(() =>
            Effect.sync(() => {
              state.leaseReleased = true;
            }),
          ),
        ),
      ),
    };
    client.sqlite.exec(`
      insert into itemTypes (itemTypeID, typeName) values (4, 'annotation');
      insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
        (90, ${ATTACHMENT_TYPE_ID}, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'RGRPDF24'),
        (91, 4, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'FDRFQ7C2'),
        (92, 4, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'TYY6Z6ZF');
      insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values
        (90, 1, 0, 'application/pdf', 'storage:paper.pdf');
      insert into itemAnnotations (itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex, position, isExternal) values
        (91, 90, 3, null, null, '#ffd400', '1', '00000|000000|00001', '{"pageIndex":0,"rects":[[0,0,10,10]]}', 0),
        (92, 90, 4, null, null, '#ff0000', '1', '00000|000000|00002', '{"pageIndex":0,"width":2,"paths":[[1,2,3,4]]}', 0);
    `);
    const app = makeApp();
    app.vault.createFolder = vi.fn(async (path: string) => {
      await mkdir(`${root}/${path}`, { recursive: true });
      return Object.assign(new TFolder(), { path });
    });
    app.vault.create.mockImplementation(
      async (path: string, content: string) => {
        expect(state.leaseReleased).toBe(false);
        await mkdir(`${root}/Literature`, { recursive: true });
        await writeFile(`${root}/${path}`, content);
        return app.vault.createFile(path, content);
      },
    );
    Object.assign(app.vault, {
      adapter: Object.assign(new FileSystemAdapter(), {
        getFullPath: (path: string) => `${root}/${path}`,
        reconcileInternalFile: async (path: string) => {
          if (!app.vault.getFileByPath(path)) app.vault.addFile(path, "");
        },
      }),
    });
    deps.app = app;
    const fallbackService = cleanup.use(
      new ExcerptImageService({
        render: async () => {
          throw new Error("PDF unavailable");
        },
        read: async () => corruptPng("truncated"),
      }),
    );
    const resolver = {
      resolve: vi.fn(
        async (request: ExcerptRequest): Promise<ExcerptOutcome> => {
          expect(state.leaseReleased).toBe(false);
          if (mode === "partial" && request.annotation.type === "image")
            throw new Error("Image renderer failed");
          if (mode === "unavailable" || mode === "collected")
            return { kind: "unavailable" };
          return availableOutcome({
            bytes: redPng,
            format: PNG_FORMAT,
            provenance: mode === "fallback" ? "zotero" : "rendered",
            freshness:
              mode === "fallback"
                ? "uncertain"
                : mode === "unchecked"
                  ? "unchecked"
                  : "checked",
          });
        },
      ),
      operation() {
        return {
          resolve: this.resolve,
          [Symbol.asyncDispose]: async () => {},
        };
      },
    };
    deps.excerptResolver = resolver;
    const engine = new TemplateEngine(grantJavaScriptTemplates());
    engine.define(
      "note",
      noteTemplates[mode] ??
        `<% for (const a of zt.annotations) { %><%= ${mode === "retain-link" ? "a.imgLink()" : "embed(a.imgLink)"} %>\n<% } %>End of note`,
    );
    const render = <T extends object>(name: string, data: T) =>
      engine.render(name, data);
    deps.template = {
      ...makeTemplate(),
      render,
      renderManagedContent: (data) => render("content", data),
    };
    const feature = createNoteFeature(deps);
    const notices: ExcerptSummary[] = [];
    const collected: ExcerptSummary[] = [];
    feature.on("excerpt-images-reported", (summary) => notices.push(summary));
    const result = await feature.createNote(
      makeItem({
        key: "RTKEY234",
        indexedKey: "RTKEY234",
        title: "Paper",
        citationKey: "paper2026",
      }),
      mode === "collected"
        ? { reportExcerpts: (summary) => collected.push(summary) }
        : undefined,
    );
    const markdown = await readFile(`${root}/Literature/Paper.md`, "utf8");
    return {
      root,
      deps,
      app,
      engine,
      resolver,
      fallbackService,
      state,
      feature,
      notices,
      collected,
      result,
      markdown,
    };
  }

  const syncPdf = (
    deps: Awaited<ReturnType<typeof createExcerptNote>>["deps"],
    md5: string,
  ) =>
    deps.db.client.sqlite.exec(
      `update itemAttachments set storageHash = '${md5}', storageModTime = 1700000000000 where itemID = 90`,
    );

  async function refreshExcerptNote(
    mode: Exclude<
      ExcerptMode,
      | "valid"
      | "fallback"
      | "unchecked"
      | "unavailable"
      | "partial"
      | "disabled"
      | "unused"
      | "chosen"
      | "reversed"
      | "collected"
    >,
    cleanup: AsyncDisposableStack,
  ) {
    const {
      root,
      deps,
      app,
      engine,
      resolver,
      fallbackService,
      state,
      feature,
      notices,
      markdown,
    } = await createExcerptNote(mode, cleanup);
    const file = app.host.file("Literature/Paper.md");
    const priorAssets = await readdir(`${root}/Images`);
    const properties = "---\nzotero-key: RTKEY234\n---\n";
    const body = `User introduction\n${formatManagedRegion(markdown)}\nUser conclusion`;
    const original = `${properties}${body}`;
    let current =
      mode === "retain-stale"
        ? `${properties}New user paragraph before the cached offsets\n${body}`
        : original;
    const otherNote = `${root}/Literature/Other.md`;
    await writeFile(otherNote, original);
    const retainedAssets: string[] = [];
    if (mode === "retain-replaced") {
      const host = Layer.mergeAll(
        layerHost({ vault: app.vault, fileManager: app.fileManager }),
        layerVaultDiskOver(app.vault),
        NodeFileSystem.layer,
      );
      for (const [request] of resolver.resolve.mock.calls) {
        const save = (bytes: Uint8Array, syncedPdfMd5: string | null) =>
          Effect.gen(function* () {
            const gate = yield* makePublicationGate;
            return yield* materializeExcerpt({
              gate,
              notePath: file.path,
              settings: yield* deps.settings.current,
              request: { ...request, syncedPdfMd5 },
              resolve: Effect.succeed(
                availableOutcome({
                  bytes,
                  format: PNG_FORMAT,
                  provenance: "rendered",
                  freshness: "checked",
                }),
              ),
            });
          }).pipe(Effect.scoped, Effect.provide(host), Effect.runPromise);
        const oldAsset = await save(redPng, null),
          newAsset = await save(bluePng, "1".repeat(32));
        if (oldAsset.kind !== "reused" || newAsset.kind !== "saved")
          throw new Error("Fixture asset creation failed");
        current = current.replace(oldAsset.path, newAsset.path);
        retainedAssets.push(newAsset.path.slice("Images/".length));
      }
    } else retainedAssets.push(...priorAssets);
    app.vault.modifyFile(file.path, current);
    Object.assign(app.metadataCache, {
      getFirstLinkpathDest: (path: string) => makeFile(path),
    });
    engine.define(
      "content",
      `<% for (const a of zt.annotations) { %><%= ${mode === "retain-link" ? "a.imgLink()" : "embed(a.imgLink)"} %>\n<% } %>`,
    );
    resolver.resolve.mockImplementation(async () =>
      mode.startsWith("retain") || mode.startsWith("reject")
        ? { kind: "unavailable" }
        : availableOutcome({
            bytes: bluePng,
            format: PNG_FORMAT,
            provenance: "rendered",
            freshness: "checked",
          }),
    );
    if (mode === "retain-corrupt-fallback")
      resolver.resolve.mockImplementation((request) =>
        fallbackService.resolve(request),
      );
    if (mode === "retain-disabled")
      Effect.runSync(deps.settings.update({ "attachment.import": false }));
    if (mode === "retain-throw")
      resolver.resolve.mockRejectedValue(new Error("Resolver failed"));
    if (mode === "retain-write")
      resolver.resolve.mockResolvedValue(
        availableOutcome({
          bytes: bluePng,
          format: PNG_FORMAT,
          provenance: "rendered",
          freshness: "checked",
        }),
      );
    if (mode.startsWith("reject"))
      for (const name of priorAssets)
        await writeFile(
          `${root}/Images/${name}`,
          corruptPng(mode === "reject-idat" ? "idat" : "truncated"),
        );
    if (mode === "retain-write")
      Object.assign(hostAppParts(app).vault.adapter, {
        getFullPath: (path: string) => {
          if (
            path.endsWith(".png") &&
            !priorAssets.some((name) => path.endsWith(name))
          )
            throw new Error("Destination write failed");
          return `${root}/${path}`;
        },
      });
    syncPdf(deps, "2".repeat(32));
    state.leaseReleased = false;
    if (mode === "overwrite") await feature.overwriteNote(file, "RTKEY234");
    else await feature.updateNote(file, { indexedKey: "RTKEY234" });
    current = app.host.text(file.path)!;
    return {
      root,
      notices,
      current,
      original,
      otherNote,
      priorAssets,
      retainedAssets,
    };
  }

  async function observeExcerpts(root: string, markdown: string) {
    const images = await readdir(`${root}/Images`).catch(() => null);
    return {
      vault: await readdir(root),
      images:
        images &&
        (await Promise.all(
          images.map((name) => readFile(`${root}/Images/${name}`)),
        )),
      embeds: markdown.split("![[Images/zotlit-excerpt-").length - 1,
      links: markdown.split("[[Images/zotlit-excerpt-").length - 1,
      wikiEmbed: markdown.includes("![["),
      embed: markdown.includes("!["),
      disabledMessage: markdown.includes(m.excerpt_image_import_disabled()),
      unavailableMessage: markdown.includes(m.excerpt_image_unavailable()),
      sourceLink: markdown.includes(
        "[Zotero](zotero://open/library/items/RGRPDF24?annotation=",
      ),
      fileLink: markdown.includes("file://"),
    };
  }

  const embedded = { links: 2, images: [redPng, redPng] };
  const placeholder = (message: "disabledMessage" | "unavailableMessage") => ({
    wikiEmbed: false,
    embed: false,
    [message]: true,
    sourceLink: true,
    fileLink: false,
  });
  const notified = (...summaries: ExcerptSummary[]) => ({
    noticesAtCreate: summaries,
    collected: [],
    notices: summaries,
  });
  const bothUnavailable = { zotero: 0, unchecked: 0, unavailable: 2 };
  const initialExcerptModes = [
    "valid",
    "fallback",
    "unchecked",
    "unavailable",
    "partial",
    "disabled",
    "unused",
    "chosen",
    "collected",
  ] as const;
  const createCases: Record<
    (typeof initialExcerptModes)[number],
    {
      excerpts: Partial<Awaited<ReturnType<typeof observeExcerpts>>>;
      resolved?: string[];
      noticesAtCreate: ExcerptSummary[];
      collected: ExcerptSummary[];
      notices: ExcerptSummary[];
    }
  > = {
    valid: { excerpts: embedded, ...notified() },
    fallback: {
      excerpts: embedded,
      ...notified({ zotero: 2, unchecked: 0, unavailable: 0 }),
    },
    unchecked: {
      excerpts: embedded,
      ...notified({ zotero: 0, unchecked: 2, unavailable: 0 }),
    },
    unavailable: {
      excerpts: placeholder("unavailableMessage"),
      ...notified(bothUnavailable),
    },
    partial: {
      excerpts: {
        embeds: 1,
        unavailableMessage: true,
        images: [expect.anything()],
      },
      ...notified({ zotero: 0, unchecked: 0, unavailable: 1 }),
    },
    disabled: {
      excerpts: { ...placeholder("disabledMessage"), vault: ["Literature"] },
      resolved: [],
      ...notified(bothUnavailable),
    },
    unused: {
      excerpts: { embed: false, vault: ["Literature"] },
      resolved: [],
      ...notified(),
    },
    chosen: {
      excerpts: { embeds: 1, images: [redPng] },
      resolved: ["TYY6Z6ZF"],
      ...notified(),
    },
    collected: {
      excerpts: placeholder("unavailableMessage"),
      noticesAtCreate: [],
      collected: [bothUnavailable],
      notices: [bothUnavailable],
    },
  };

  it.each(initialExcerptModes)(
    "gives a new note the images that its template prints, and draws no other (%s)",
    async (mode) => {
      await using cleanup = new AsyncDisposableStack();
      const {
        root,
        resolver,
        state,
        feature,
        notices,
        collected,
        result,
        markdown,
      } = await createExcerptNote(mode, cleanup);
      const { resolved = ["FDRFQ7C2", "TYY6Z6ZF"], ...expected } =
        createCases[mode];
      expect({ notices: [...notices], collected }).toEqual({
        notices: expected.noticesAtCreate,
        collected: expected.collected,
      });
      for (const summary of collected) feature.reportExcerptImages(summary);
      expect(result.outcome).toBe("created");
      expect(state.leaseReleased).toBe(true);
      expect(markdown).toContain(
        mode === "unused" ? "Text only" : "End of note",
      );
      expect(await observeExcerpts(root, markdown)).toMatchObject(
        expected.excerpts,
      );
      expect(notices).toEqual(expected.notices);
      expect(
        resolver.resolve.mock.calls.map(([request]) => ({
          key: request.annotation.key,
          type: request.annotation.type,
          parent: request.attachmentKey,
          source: request.source.kind,
          pdf: request.pdfPath,
        })),
      ).toEqual(
        [
          { key: "FDRFQ7C2", type: "image" },
          { key: "TYY6Z6ZF", type: "ink" },
        ]
          .filter(({ key }) => resolved.includes(key))
          .map((annotation) => ({
            ...annotation,
            parent: "RGRPDF24",
            source: "zotero-db",
            pdf: "/zotero/storage/RGRPDF24/paper.pdf",
          })),
      );
    },
  );

  it.each([
    "retain",
    "retain-corrupt-fallback",
    "retain-disabled",
    "retain-throw",
    "retain-write",
    "retain-link",
    "retain-stale",
    "retain-replaced",
  ] as const)(
    "keeps the linked excerpts when a refresh cannot replace them (%s)",
    async (mode) => {
      await using cleanup = new AsyncDisposableStack();
      const r = await refreshExcerptNote(mode, cleanup);
      expect(await readFile(r.otherNote, "utf8")).toBe(r.original);
      for (const name of r.priorAssets)
        expect(await readFile(`${r.root}/Images/${name}`)).toEqual(redPng);
      expect(r.current).toContain("User introduction");
      expect(r.current).toContain("User conclusion");
      for (const name of r.retainedAssets) expect(r.current).toContain(name);
      expect(r.priorAssets.filter((name) => r.current.includes(name))).toEqual(
        mode === "retain-replaced" ? [] : r.priorAssets,
      );
      expect(r.notices).toEqual([
        { zotero: 0, unchecked: 0, unavailable: 0, notRefreshed: 2 },
      ]);
    },
  );

  it.each([
    ["reject-truncated", "truncated"],
    ["reject-idat", "idat"],
  ] as const)(
    "falls back to placeholders when the linked excerpts are corrupt (%s)",
    async (mode, corruption) => {
      await using cleanup = new AsyncDisposableStack();
      const r = await refreshExcerptNote(mode, cleanup);
      expect(await readFile(r.otherNote, "utf8")).toBe(r.original);
      for (const name of r.priorAssets)
        expect(await readFile(`${r.root}/Images/${name}`)).toEqual(
          corruptPng(corruption),
        );
      expect(r.current).toContain("User introduction");
      expect(r.current).toContain("User conclusion");
      expect(r.current).toContain(
        "[Zotero](zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=1)",
      );
      expect(r.current).not.toContain("file://");
      expect(r.current).not.toContain("zotlit-excerpt-");
      expect(r.notices).toEqual([{ zotero: 0, unchecked: 0, unavailable: 2 }]);
    },
  );

  it.each([
    ["refresh", ["User introduction", "User conclusion"]],
    ["overwrite", []],
  ] as const)(
    "replaces the linked excerpts with fresh ones (%s)",
    async (mode, userText) => {
      await using cleanup = new AsyncDisposableStack();
      const r = await refreshExcerptNote(mode, cleanup);
      expect(await readFile(r.otherNote, "utf8")).toBe(r.original);
      for (const name of r.priorAssets)
        expect(await readFile(`${r.root}/Images/${name}`)).toEqual(redPng);
      expect(
        ["User introduction", "User conclusion"].filter((text) =>
          r.current.includes(text),
        ),
      ).toEqual(userText);
      for (const name of r.priorAssets) expect(r.current).not.toContain(name);
      expect(await readdir(`${r.root}/Images`)).toHaveLength(4);
      expect(r.notices).toEqual([]);
    },
  );

  it.each([
    ["unused", "Text only", []],
    ["chosen", INK_IMAGES, ["TYY6Z6ZF"]],
  ] as const)(
    "draws only the images that its template prints when it rewrites a note (%s)",
    async (mode, content, drawn) => {
      await using cleanup = new AsyncDisposableStack();
      const { app, deps, engine, feature, resolver, state } =
        await createExcerptNote(mode, cleanup);
      engine.define("content", content);
      const file = app.host.file("Literature/Paper.md");
      app.vault.modifyFile(
        file.path,
        `---\nzotero-key: RTKEY234\n---\n${formatManagedRegion("Old")}`,
      );
      for (const [md5, rewrite] of [
        [
          "1".repeat(32),
          () => feature.updateNote(file, { indexedKey: "RTKEY234" }),
        ],
        ["2".repeat(32), () => feature.overwriteNote(file, "RTKEY234")],
      ] as const) {
        syncPdf(deps, md5);
        resolver.resolve.mockClear();
        state.leaseReleased = false;
        await rewrite();
        expect(app.host.text(file.path)).not.toContain("Old");
        expect(
          resolver.resolve.mock.calls.map(
            ([request]) => request.annotation.key,
          ),
        ).toEqual(drawn);
      }
    },
  );

  it("keeps the order of a template that reverses the annotations in place and prints their images", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { app, engine, feature, markdown, state } = await createExcerptNote(
      "reversed",
      cleanup,
    );
    engine.define("content", REVERSED_IMAGES);
    const file = app.host.file("Literature/Paper.md");
    app.vault.modifyFile(
      file.path,
      `---\nzotero-key: RTKEY234\n---\n${formatManagedRegion("Old")}`,
    );
    const keys = (text: string) => text.match(/^[A-Z0-9]{8}(?= !)/gm);
    state.leaseReleased = false;
    await feature.updateNote(file, { indexedKey: "RTKEY234" });
    const updated = app.host.text(file.path)!;
    state.leaseReleased = false;
    await feature.overwriteNote(file, "RTKEY234");
    const overwritten = app.host.text(file.path)!;

    const reversed = ["TYY6Z6ZF", "FDRFQ7C2"];
    expect({
      created: keys(markdown),
      updated: keys(updated),
      overwritten: keys(overwritten),
    }).toEqual({
      created: reversed,
      updated: reversed,
      overwritten: reversed,
    });
  });

  it("gives each render the whole path of a collection when the template shortens it in place", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { app, deps, engine, feature, state } = await createExcerptNote(
      "unused",
      cleanup,
    );
    deps.db.client.sqlite.exec(`
      insert into collections (collectionID, collectionName, libraryID, key) values (1, 'Reading', 1, 'CLCTN234');
      insert into collectionItems (collectionID, itemID) values (1, 1);
    `);
    engine.define(
      "content",
      `<%= zt.collections.map((c) => c.path.pop()).join() %>\n${INK_IMAGES}`,
    );
    const file = app.host.file("Literature/Paper.md");
    app.vault.modifyFile(
      file.path,
      `---\nzotero-key: RTKEY234\n---\n${formatManagedRegion("Old")}`,
    );
    state.leaseReleased = false;

    await feature.updateNote(file, { indexedKey: "RTKEY234" });

    expect(app.host.text(file.path)).toMatch(/^Reading\n!\[\[Images\//m);
  });

  it("gives a property of a Profile document the link of its image when it updates a note", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { app, deps, feature, root, state } = await createExcerptNote(
      "unused",
      cleanup,
    );
    const id = "Bk3Qn7XvT2Lp" as ProfileId;
    deps.settings = makeSettings({
      "attachment.import": true,
      "attachment.folder-path": "Images",
      profiles: [{ id, label: "Reading", document: "reading.md" }],
    });
    deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter([
          {
            key: "cover",
            merge: "replace",
            js: "zt.annotations[0].imgLink()",
          },
        ]),
      });
    const file = app.host.file("Literature/Paper.md");
    app.vault.modifyFile(
      file.path,
      `---\nzotero-key: RTKEY234\nzotlit-profile: ${id}\n---\n`,
    );
    state.leaseReleased = false;

    await feature.updateNote(file, { indexedKey: "RTKEY234" });

    const [image] = await readdir(`${root}/Images`);
    expect(parseFrontMatter(app.host.text(file.path)!).cover).toBe(
      `[[Images/${image}]]`,
    );
  });

  it("resolves note helpers by item key, then filename fallback", async () => {
    const root = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: "root2024",
    });
    const byItemKey = makeItem({
      itemID: 2,
      key: "RELKEY23",
      indexedKey: "RELKEY23",
      title: "B Related",
      citationKey: "relkey2024",
    });
    const byCitekey = makeItem({
      itemID: 3,
      key: "RELCITE2",
      indexedKey: "RELCITE2",
      title: "C Related",
      citationKey: "relcite2024",
    });
    const fallback = makeItem({
      itemID: 4,
      key: "RELFALL2",
      indexedKey: "RELFALL2",
      title: "A Related",
      citationKey: "relfallback2024",
    });

    const existingByItemKey = makeFile("Notes/Existing by item.md");
    const app = makeApp();
    const deps: TestDeps = {
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: (key) =>
          key === byItemKey.indexedKey ? [existingByItemKey] : [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    };

    seedRelatedItems(deps.db.client, root.itemID, [
      fallback,
      byItemKey,
      byCitekey,
    ]);

    using update = vi.spyOn(deps.settings, "update");
    const file = createdFile(await createNoteFeature(deps).createNote(root));

    expect(file.path).toBe("Literature/Root.md");
    expect(update).not.toHaveBeenCalled();
    expect(app.vault.contents.get("Literature/Root.md")).toContain(
      [
        "root:Literature/Root.md|[[Literature/Root.md|Root alias]]",
        "A Related:Literature/A Related.md|[[Literature/A Related.md|A Related]]",
        "B Related:Notes/Existing by item.md|[[Notes/Existing by item.md|B Related]]",
        "C Related:Literature/C Related.md|[[Literature/C Related.md|C Related]]",
      ].join("\n"),
    );
    expect(app.fileManager.links).toEqual([
      {
        path: "Literature/Root.md",
        sourcePath: "Literature/Root.md",
        alias: "Root alias",
      },
      {
        path: "Literature/A Related.md",
        sourcePath: "Literature/Root.md",
        alias: "A Related",
      },
      {
        path: "Notes/Existing by item.md",
        sourcePath: "Literature/Root.md",
        alias: "B Related",
      },
      {
        path: "Literature/C Related.md",
        sourcePath: "Literature/Root.md",
        alias: "C Related",
      },
    ]);
  });

  it("feeds the filename template the same item-own shape in creation and synthetic fallback", async () => {
    const root = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });
    const related = makeItem({
      itemID: 2,
      key: "RELFALL2",
      indexedKey: "RELFALL2",
      title: "Related",
      citationKey: null,
    });

    const app = makeApp();
    const deps: TestDeps = {
      app,
      template: {
        renderManagedContent: () => "",
        frontmatterFields: [],
        getLiteratureNoteTemplate: () => undefined,
        renderFilename<T extends object>(data: T): string {
          const d = data as {
            title: string | null;
            notePath: string | null;
            noteLink: (alias?: string, subpath?: string) => string | null;
          };
          return `${d.title}-${d.notePath}${d.noteLink()}`;
        },
        render<T extends object>(_name: string, data: T): string {
          const ctx = data as {
            noteLink: (alias?: string) => string | null;
            relatedItems: readonly {
              noteLink: (alias?: string) => string | null;
            }[];
          };
          return `root:${ctx.noteLink()}\nrelated:${ctx.relatedItems[0]!.noteLink()}`;
        },
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    };

    seedRelatedItems(deps.db.client, root.itemID, [related]);

    const file = createdFile(await createNoteFeature(deps).createNote(root));

    expect(file.path).toBe("Literature/Root-.md");

    expect(app.fileManager.links).toContainEqual(
      expect.objectContaining({ path: "Literature/Related-.md" }),
    );

    expect(app.fileManager.links).toContainEqual(
      expect.objectContaining({ path: "Literature/Root-.md" }),
    );
  });

  it.each([
    { format: "shortest", others: [], link: "Root" },
    { format: "shortest", others: ["Other/Root.md"], link: "Literature/Root" },
    { format: "relative", others: [], link: "Root" },
    { format: "absolute", others: [], link: "Literature/Root" },
  ] as const)(
    "links a new note to itself as [[$link]] in the format $format beside $others, as Obsidian does once the note is there",
    async ({ format, others, link }) => {
      const { file, body, later } = await createSelfLinkedNote(format, others);

      expect(file.path).toBe("Literature/Root.md");
      expect(body).toContain(`[[${link}]] [[${link}|Me]] [[#Notes]]`);
      expect(body).toContain(later);
    },
  );

  it.each(["Literature", "literature"])(
    "links a new note to itself at the suffixed path that it takes in the held folder %s",
    async (folder) => {
      const { file, body, later } = await createSelfLinkedNote(
        "shortest",
        [`${folder}/Root.md`],
        { filename: `Root${filenameSuffix()}` },
      );

      expect(file.path).toBe(`${folder}/${file.name}`);
      expect(file.basename).toMatch(/^Root_[\w-]{6}$/);
      expect(body).toContain(`[[${file.basename}]]`);
      expect(body).toContain(later);
    },
  );

  it("links a new note to itself in a folder that the vault holds in another letter case", async () => {
    const { file, body, later } = await createSelfLinkedNote("relative", [
      "literature/Other.md",
    ]);

    expect(file.path).toBe("literature/Root.md");
    expect(body).toContain("[[Root]] [[Root|Me]] [[#Notes]]");
    expect(body).toContain(later);
    expect(body).toContain("at literature/Root.md");
  });

  it("links a new note to itself at the file name of its Profile", async () => {
    const { file, body, later } = await createSelfLinkedNote("shortest", [], {
      profileFilename: "Book Root",
    });

    expect(file.path).toBe("Literature/Book Root.md");
    expect(body).toContain("[[Book Root]] [[Book Root|Me]] [[#Notes]]");
    expect(body).toContain(later);
  });

  it("creates a Profile document filename at a free suffixed path in one create", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });

    const app = makeApp({ "Literature/Root.md": "" });
    const create = app.vault.create;
    const document = makeDocumentTemplate({
      filename: `Root${filenameSuffix()}`,
    });

    const deps: TestDeps = {
      app,
      template: {
        ...makeTemplate(),
        getLiteratureNoteTemplate: () => document,
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [
          {
            id: profileId,
            label: "Books",
            document: "books.md",
          },
        ],
      }),
      attachmentImport: blockedAttachmentImport,
    };

    using update = vi.spyOn(deps.settings, "update");
    const file = createdFile(
      await createNoteFeature(deps).createNote(item, { profile: profileId }),
    );

    expect(file.path).toMatch(/^Literature\/Root_[\w-]{6}\.md$/);
    expect(update).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
    expect(document.renderForCreate).toHaveBeenCalledTimes(1);
  });

  it("awaits noteIndex.whenIndexed (not just ready) before writing the note", async () => {
    const item = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });

    let resolveIndexed!: () => void;
    const whenIndexed = new Promise<void>((resolve) => {
      resolveIndexed = resolve;
    });
    const indexingRequested = Promise.withResolvers<void>();
    let createCalledBeforeSignal = false;

    const app = makeApp();
    const create = app.vault.create;
    app.vault.create = vi.fn(async (path: string, content: string) => {
      createCalledBeforeSignal = true;
      return create(path, content);
    });
    const deps: TestDeps = {
      app,
      template: {
        renderManagedContent: () => "",
        frontmatterFields: [],
        getLiteratureNoteTemplate: () => undefined,
        renderFilename: () => "Root",
        render: () => "body",
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: () => {
          indexingRequested.resolve();
          return whenIndexed;
        },
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    };

    const createPromise = createNoteFeature(deps).createNote(item);
    await indexingRequested.promise;
    expect(createCalledBeforeSignal).toBe(false);

    resolveIndexed();
    await createPromise;
    expect(createCalledBeforeSignal).toBe(true);
  });

  it("refuses creation after the index settles when the item already has a literature note", async () => {
    const item = makeCreateGateItem();
    const existing = makeFile("Literature/Existing.md");
    const app = makeApp();
    let indexed = false;
    const deps: TestDeps = {
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {
          indexed = true;
        },
        getNotesByItemKey: (indexedKey) => {
          expect(indexed).toBe(true);
          return indexedKey === item.indexedKey ? [existing] : [];
        },
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    };
    const create = app.vault.create;

    seedRememberedProfile(deps.settings, "Bk3Qn7XvT2Lp" as ProfileId);
    using update = vi.spyOn(deps.settings, "update");
    const result = await createNoteFeature(deps).createNote(item);

    expect(result).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "literature-note-exists",
        hint: "Open the existing Literature Note instead of creating another.",
        indexedKey: "RTKEY234",
        paths: ["Literature/Existing.md"],
      },
    });
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("returns a diagnostic that lists every duplicate literature note", async () => {
    const item = makeCreateGateItem();
    const app = makeApp();
    const deps: TestDeps = {
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [
          makeFile("Literature/Newer.md"),
          makeFile("Archive/Older.md"),
        ],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    };
    const create = app.vault.create;

    const result = await createNoteFeature(deps).createNote(item);

    expect(result).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "duplicate-literature-notes",
        hint: "Resolve the duplicate Literature Notes, then run create again.",
        indexedKey: "RTKEY234",
        paths: ["Literature/Newer.md", "Archive/Older.md"],
      },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it("serializes concurrent creates and refuses the second result", async () => {
    const item = makeCreateGateItem();
    const app = makeApp();
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    const create = app.vault.create;
    const gatedCreate = vi.fn(async (path: string, content: string) => {
      await createGate;
      return create(path, content);
    });
    app.vault.create = gatedCreate;
    const feature = createNoteFeature({
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    });

    const first = feature.createNote(item);
    const second = feature.createNote(item);
    releaseCreate();

    const [created, refused] = await Promise.all([first, second]);
    expect(created.outcome).toBe("created");
    expect(refused).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "literature-note-exists",
        hint: "Open the existing Literature Note instead of creating another.",
        indexedKey: "RTKEY234",
        paths: ["Literature/Root.md"],
      },
    });
    expect(gatedCreate).toHaveBeenCalledOnce();
  });

  it("refuses an immediate repeat before the Note Index observes the created file", async () => {
    const item = makeCreateGateItem();
    const app = makeApp();
    app.metadataCache.hold();
    const create = app.vault.create;
    const feature = createNoteFeature({
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    });

    const created = await feature.createNote(item);
    const refused = await feature.createNote(item);

    expect(created.outcome).toBe("created");
    expect(refused.outcome).toBe("refused");
    expect(create).toHaveBeenCalledOnce();
  });

  it("allows recreation after the created file loses its Zotero key", async () => {
    const item = makeCreateGateItem();
    const app = makeApp();
    app.metadataCache.hold();
    const feature = createNoteFeature({
      app,
      template: {
        ...makeTemplate(),
        renderFilename: () => `Root${filenameSuffix()}`,
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: blockedAttachmentImport,
    });

    const first = await feature.createNote(item);
    app.vault.modifyFile(createdFile(first).path, "Body");
    app.metadataCache.settle();
    const second = await feature.createNote(item);

    expect(first.outcome).toBe("created");
    expect(second.outcome).toBe("created");
    expect(app.vault.create).toHaveBeenCalledTimes(2);
  });

  it("refuses a retry when post-create import flushing fails", async () => {
    const item = makeCreateGateItem();
    const app = makeApp();
    app.metadataCache.hold();
    const template = makeTemplate();
    template.renderFilename = () => `Root${filenameSuffix()}`;
    const feature = createNoteFeature({
      app,
      template,
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: {
        prepare: () =>
          Effect.succeed({
            decide: blockedDecide,
            resolveLink: () => () => "",
            discard: Effect.void,
            flush: Effect.fail(
              AttachmentCopyError.make({
                message: "File already exists.",
                cause: undefined,
              }),
            ),
          }),
      },
    });

    await expect(feature.createNote(item)).rejects.toThrow(
      "File already exists.",
    );
    const retry = await feature.createNote(item);

    expect(retry.outcome).toBe("refused");
    expect(app.vault.create).toHaveBeenCalledOnce();
  });

  it("copies the attachments of a created note when an interrupt reaches its pending write", async () => {
    const item = makeCreateGateItem();
    const app = makeApp();
    const write = app.vault.create.getMockImplementation()!;
    const started = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    app.vault.create.mockImplementationOnce(async (...args) => {
      started.resolve();
      await held.promise;
      return write(...args);
    });
    const flush = vi.fn(() => ({
      copied: 0,
      skipped: 0,
      missing: 0,
      blocked: 0,
      refused: 0,
    }));
    const template = makeTemplate();
    template.renderFilename = () => `Root${filenameSuffix()}`;
    const feature = createNoteFeature({
      app,
      template,
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings(),
      attachmentImport: {
        prepare: () =>
          Effect.succeed({
            decide: blockedDecide,
            resolveLink: () => () => "",
            discard: Effect.void,
            flush: Effect.sync(flush),
          }),
      },
    });

    const running = feature.forkCreateNote(item);
    await started.promise;
    const interrupted = feature.interrupt(running);
    held.resolve();
    await interrupted;

    expect(app.vault.create).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledOnce();
  });

  it("creates under an explicit Profile with its folder, stamp, and citation style", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeItem({
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: "root2024",
    });
    const app = makeApp();
    const deps: TestDeps = {
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [
          {
            id: profileId,
            label: "Books",
            bindings: {
              "note.literature-folder": "Books",
              "citation.references-style": "apa",
            },
          },
        ],
      }),
      attachmentImport: blockedAttachmentImport,
    };

    const file = createdFile(
      await createNoteFeature(deps).createNote(item, { profile: profileId }),
    );

    expect(file.path).toBe("Books/Root.md");
    expect(app.vault.contents.get(file.path)).toContain(
      `${FIELD_LITERATURE_NOTE_PROFILE}: Books (Bk3Qn7XvT2Lp)`,
    );
    expect(app.vault.contents.get(file.path)).toContain(
      `${FIELD_CITATION_STYLE}: apa`,
    );
  });

  it("keeps the default Profile on legacy rendering while conversion is pending", async () => {
    const app = makeApp();
    const template = makeTemplate();
    const renderLegacy = vi.spyOn(template, "render");
    const result = await createNoteFeature({
      app,
      template,
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({ "note.template-conversion-pending": true }),
      attachmentImport: blockedAttachmentImport,
    }).createNote(makeCreateGateItem());

    expect(result.outcome).toBe("created");
    expect(renderLegacy).toHaveBeenCalledWith("note", expect.anything());
  });

  it("gates added Profiles while legacy template conversion is pending", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const app = makeApp();
    const result = await createNoteFeature({
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        "note.template-conversion-pending": true,
        profiles: [{ id: profileId, label: "Books" }],
      }),
      attachmentImport: { prepare: vi.fn() },
    }).createNote(makeCreateGateItem(), { profile: profileId });

    expect(result).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "literature-note-template-conversion-required",
        hint: stringContaining("Convert"),
        profileId,
        indexedKey: "RTKEY234",
      },
    });
    expect(app.vault.create).not.toHaveBeenCalled();
  });

  it("uses the converted document for the default Profile", async () => {
    const app = makeApp();
    const document = makeDocumentTemplate({
      createBody: `# Converted\n\n${formatManagedRegion("BODY")}`,
      filename: "Converted-Root",
    });
    const result = await createNoteFeature({
      app,
      template: {
        ...makeTemplate(),
        getLiteratureNoteTemplate: (reference) =>
          reference === "zotlit-profile.default.md" ? document : undefined,
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        defaultDocument: "zotlit-profile.default.md",
      }),
      attachmentImport: blockedAttachmentImport,
    }).createNote(makeCreateGateItem());

    const file = createdFile(result);
    expect(file.path).toBe("Literature/Converted-Root.md");
    expect(document.renderForCreate).toHaveBeenCalledOnce();
  });

  it("reads a created note's Managed Frontmatter `now` from the Effect clock", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeCreateGateItem();
    const app = makeApp();
    const document = makeDocumentTemplate({
      createBody: formatManagedRegion("BODY"),
      filename: `Clock-Root${filenameSuffix()}`,
      frontmatter: compileDocumentFrontmatter([
        { key: "created", merge: "replace", value: { $eval: "now" } },
      ]),
    });
    const feature = createNoteFeature({
      app,
      template: {
        ...makeTemplate(),
        getLiteratureNoteTemplate: (reference) =>
          reference === "clock.md" ? document : undefined,
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [{ id: profileId, label: "Clock", document: "clock.md" }],
      }),
      attachmentImport: blockedAttachmentImport,
    });

    const file = createdFile(
      await feature.createNoteAt(
        item,
        { profile: profileId },
        DateTime.toEpochMillis(DateTime.makeUnsafe("2024-03-01T08:00:00Z")),
      ),
    );

    expect(app.vault.contents.get(file.path)).toContain(
      "created: 2024-03-01T08:00:00Z",
    );
  });

  it("creates a Profile note from its document body, filename, and frontmatter", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeCreateGateItem();
    const app = makeApp();
    const document = makeDocumentTemplate({
      createBody: `# Books layout\n\n${formatManagedRegion("BOOK BODY")}`,
      filename: `Book-Root${filenameSuffix()}`,
      frontmatter: compileDocumentFrontmatter([
        { key: "2", merge: "replace", value: "two" },
        { key: "__proto__", merge: "replace", value: "safe" },
        { key: "conditional", merge: "replace", value: { $if: "false" } },
        { key: "1", merge: "replace", value: "one" },
      ]),
    });
    const template: TestDeps["template"] = {
      ...makeTemplate(),
      getLiteratureNoteTemplate: (reference) =>
        reference === "books.md" ? document : undefined,
    };
    const renderLegacy = vi.spyOn(template, "render");
    const deps: TestDeps = {
      app,
      template,
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [
          {
            id: profileId,
            label: "Books",
            document: "books.md",
            bindings: { "note.literature-folder": "Books" },
          },
        ],
      }),
      attachmentImport: blockedAttachmentImport,
    };

    const file = createdFile(
      await createNoteFeature(deps).createNote(item, { profile: profileId }),
    );

    expect(file.path).toBe("Books/Book-Root.md");
    expect(app.vault.contents.get(file.path)).toContain(
      `# Books layout\n\n${formatManagedRegion("BOOK BODY")}`,
    );
    const content = app.vault.contents.get(file.path)!;
    expect(content).toContain('"2": two');
    expect(content).toContain("__proto__: safe");
    expect(content).toContain('"1": one');
    expect(content).not.toContain("conditional:");
    expect(content.indexOf('"2": two')).toBeLessThan(
      content.indexOf("__proto__: safe"),
    );
    expect(content.indexOf("__proto__: safe")).toBeLessThan(
      content.indexOf('"1": one'),
    );
    expect(content).toContain(`${FIELD_ZOTERO_KEY}: RTKEY234`);
    expect(content).toContain(
      `${FIELD_LITERATURE_NOTE_PROFILE}: Books (Bk3Qn7XvT2Lp)`,
    );
    expect(document.renderForCreate).toHaveBeenCalledOnce();
    expect(document.renderFilename).toHaveBeenCalled();
    expect(renderLegacy).not.toHaveBeenCalledWith("note", expect.anything());
  });

  it("rejects with MissingTemplateError and writes nothing when the Profile document calls a Shared Partial the vault holds no document for", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeCreateGateItem();
    const app = makeApp();
    const document = makeDocumentTemplate();
    document.renderForCreate.mockImplementation(() => {
      throw new MissingTemplateError("venue-line");
    });
    const deps: TestDeps = {
      app,
      template: {
        ...makeTemplate(),
        getLiteratureNoteTemplate: (reference) =>
          reference === "books.md" ? document : undefined,
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      }),
      attachmentImport: blockedAttachmentImport,
    };

    await expect(
      createNoteFeature(deps).createNote(item, { profile: profileId }),
    ).rejects.toMatchObject({
      name: "MissingTemplateError",
      templateName: "venue-line",
    });
    expect(app.vault.create).not.toHaveBeenCalled();
  });

  it.each([
    { entry: { key: "scripted", js: "zt.title" }, field: "scripted" },
    { entry: { js: "({ title: zt.title })" }, field: "entry #1" },
  ])(
    "refuses create before writing when document $field is inert",
    async ({ entry, field }) => {
      const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
      const app = makeApp();
      const document = makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter(
          [{ ...entry, merge: "replace" }],
          false,
        ),
      });
      const result = await createNoteFeature({
        app,
        template: {
          ...makeTemplate(),
          getLiteratureNoteTemplate: () => document,
        },
        ...makeDbDeps(),
        noteIndex: {
          whenIndexed: async () => {},
          getImportedNoteByNoteKey: () => [],
          getNotesByItemKey: () => [],
        },
        zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
        settings: makeSettings({
          profiles: [{ id: profileId, label: "Books", document: "books.md" }],
        }),
        attachmentImport: blockedAttachmentImport,
      }).createNote(makeCreateGateItem(), { profile: profileId });

      expect(result).toMatchObject({
        outcome: "refused",
        diagnostic: {
          code: "managed-frontmatter-refused",
          failures: [
            {
              field,
              message: stringContaining(field),
              hint: anyOf(String),
            },
          ],
        },
      });
      expect(app.vault.create).not.toHaveBeenCalled();
      expect(document.renderForCreate).not.toHaveBeenCalled();
    },
  );

  it("refuses create when a Profile document is missing", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const app = makeApp();
    const deps: TestDeps = {
      app,
      template: {
        ...makeTemplate(),
        getLiteratureNoteTemplate: () => undefined,
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [
          {
            id: profileId,
            label: "Books",
            document: "missing.md",
          },
        ],
      }),
      attachmentImport: { prepare: vi.fn() },
    };

    const result = await createNoteFeature(deps).createNote(
      makeCreateGateItem(),
      { profile: profileId },
    );

    expect(result).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "missing-literature-note-template",
        hint: stringContaining("Restore"),
        document: "missing.md",
        indexedKey: "RTKEY234",
      },
    });
    expect(app.vault.create).not.toHaveBeenCalled();
  });

  it("returns a Profile conflict when an explicit create disagrees with the existing stamp", async () => {
    const existingProfileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const requestedProfileId = "Rz9Wm4YfH6Kd" as ProfileId;
    const app = makeApp({
      "Books/Root.md": `---\n${FIELD_LITERATURE_NOTE_PROFILE}: ${existingProfileId}\n---\n`,
    });
    const existing = app.host.file("Books/Root.md");
    const deps: TestDeps = {
      app,
      template: makeTemplate(),
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [existing],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [
          { id: existingProfileId, label: "Books" },
          { id: requestedProfileId, label: "Papers" },
        ],
      }),
      attachmentImport: blockedAttachmentImport,
    };

    const result = await createNoteFeature(deps).createNote(
      makeCreateGateItem(),
      { profile: requestedProfileId },
    );

    expect(result).toEqual({
      outcome: "refused",
      diagnostic: {
        code: "literature-note-profile-conflict",
        hint: stringContaining("Keep"),
        indexedKey: "RTKEY234",
        path: "Books/Root.md",
        existingProfile: existingProfileId,
        requestedProfile: requestedProfileId,
      },
    });
  });
});

describe("overwriteNote", () => {
  it("re-emits the stamp with the Profile's current label", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });
    const harness = makeUpdateHarness({
      content: "Old body content",
      frontmatter: {
        [FIELD_ZOTERO_KEY]: "RTKEY234",
        [FIELD_LITERATURE_NOTE_PROFILE]: `Reading notes (${profileId})`,
      },
      settings: {
        profiles: [{ id: profileId, label: "Books" }],
      },
    });
    seedItem(harness.deps.db.client, item);

    const result = await createNoteFeature(harness.deps).overwriteNote(
      harness.file("Books/Root.md"),
      item.indexedKey,
    );

    expect(result.diagnostic).toBeUndefined();
    expect(harness.frontmatter()).toMatchObject({
      [FIELD_LITERATURE_NOTE_PROFILE]: "Books (Bk3Qn7XvT2Lp)",
    });
  });

  it("writes the new body right after the Properties block, as create does", async () => {
    const item = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });
    const harness = makeUpdateHarness({
      content: "\n\nOld body content",
      frontmatter: { [FIELD_ZOTERO_KEY]: "RTKEY234" },
    });
    seedItem(harness.deps.db.client, item);
    harness.deps.template.render = (name: string) =>
      name === "note" ? "New body content" : "";

    const result = await createNoteFeature(harness.deps).overwriteNote(
      harness.file("Literature/Root.md"),
      item.indexedKey,
    );

    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
    expect(harness.content()).toBe("New body content");
  });

  it("refuses before writing when a document field fails", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const item = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });
    const harness = makeUpdateHarness({
      content: "Old body content",
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      },
    });
    seedItem(harness.deps.db.client, item);
    harness.deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter([
          { key: "broken", merge: "replace", expr: "zt.title | flatten" },
          { key: "library", merge: "replace", expr: "zt.libraryID" },
        ]),
      });

    const result = await createNoteFeature(harness.deps).overwriteNote(
      harness.file("Books/Root.md"),
      item.indexedKey,
    );

    expect(result.diagnostic).toMatchObject({
      code: "managed-frontmatter-refused",
      failures: [
        { field: "broken" },
        {
          field: "library",
          message: stringContaining("libraryID"),
          hint: stringContaining("groupID"),
        },
      ],
    });
    expect(harness.content()).toBe("Old body content");
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("keeps a CRLF note's Properties block when it overwrites the body", async () => {
    const item = makeItem({
      itemID: 1,
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Root",
      citationKey: null,
    });

    const harness = makeUpdateHarness({ content: "" });
    seedItem(harness.deps.db.client, item);
    harness.deps.template.render = (name: string) =>
      name === "note" ? "New body content" : "";
    harness.host.vault.createFile(
      "Literature/Root.md",
      "---\r\nzotero-key: RTKEY234\r\n---\r\nOld body content",
    );
    const file = harness.file("Literature/Root.md");

    await createNoteFeature(harness.deps).overwriteNote(file, item.indexedKey);

    expect(harness.host.text(file.path)).toBe(
      "---\r\nzotero-key: RTKEY234\n---\r\nNew body content",
    );
  });
});

interface UpdateHarness {
  deps: TestDeps;
  host: ObsidianHost;
  file: (path: string) => TFile;
  content: () => string;
  frontmatter: () => Record<string, unknown>;
  renderContent: ReturnType<typeof vi.fn>;
  processMock: ReturnType<
    typeof vi.fn<
      (file: TFile, update: (content: string) => string) => Promise<string>
    >
  >;
}

function makeUpdateHarness(options: {
  content: string;
  frontmatter?: Record<string, unknown>;
  renderedRegion?: string;
  frontmatterFields?: readonly CompiledFrontmatterField[];
  settings?: Partial<Settings> & Partial<ResolvedLiteratureNoteProfileBindings>;
}): UpdateHarness {
  const properties = {
    [FIELD_ZOTERO_KEY]: "ABC23456",
    ...options.frontmatter,
  };
  const text = `---\n${stringifyYaml(properties)}---\n${options.content}`;
  const host = createObsidianHost();
  const processMock = vi.fn(host.vault.process.bind(host.vault));
  host.vault.process = processMock;
  let note: TFile | undefined;
  const noteText = (): string => {
    if (!note) throw new Error("No note placed");
    return host.text(note.path)!;
  };
  const renderContent = vi.fn(
    () => options.renderedRegion ?? formatManagedRegion("NEW BODY"),
  );

  const template: TestDeps["template"] = {
    renderManagedContent: () => renderContent(),
    frontmatterFields: options.frontmatterFields ?? [],
    getLiteratureNoteTemplate: () => undefined,
    renderFilename: () => "",
    render: <T extends object>(name: string, _data: T): string =>
      name === "content" ? renderContent() : "",
  };

  const deps: TestDeps = {
    app: {
      ...host.app,
      fileManager: Object.assign(new MemoryFileManager(), {
        generateMarkdownLink: () => "",
        renameFile: vi.fn(),
      }),
    },
    bridge: {
      runSync: Effect.runSync,
      runPromise: Effect.runPromise,
      runPromiseExit: Effect.runPromiseExit,
    },
    template,
    ...makeDbDeps(),
    noteIndex: {
      getImportedNoteByNoteKey: () => [],
      whenIndexed: async () => {},
      getNotesByItemKey: () => [],
    },
    zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
    settings: makeSettings(options.settings),
    attachmentImport: blockedAttachmentImport,
  };

  const stamped = properties[FIELD_ZOTERO_KEY];
  if (typeof stamped === "string")
    seedItem(
      deps.db.client,
      makeItem({
        key: stamped,
        indexedKey: stamped,
        title: "A Study",
        citationKey: "smith2024",
      }),
    );

  return {
    deps,
    host,
    file: (path) => {
      const file =
        host.vault.getFileByPath(path) ?? host.vault.createFile(path, text);
      note ??= file;
      return file;
    },
    content: () =>
      noteText().slice(getFrontMatterInfo(noteText()).contentStart),
    frontmatter: () => parseFrontMatter(noteText()),
    renderContent,
    processMock,
  };
}

function updateContext(
  overrides: Partial<NoteTemplateContext> = {},
): NoteTemplateContext {
  return {
    indexedKey: "ABC23456",
    citationKey: "smith2024",
    title: "A Study",
    relatedItems: [],
    ...overrides,
  } satisfies Partial<NoteTemplateContext> as NoteTemplateContext;
}

describe("updateNote", () => {
  it.each(["full", "metadata"] as const)(
    "preserves a replacement file when the session changes during %s preparation",
    async (scope) => {
      const replacementBody = `${formatManagedRegion("REPLACEMENT NOTE")}\nReplacement personal writing`;
      const harness = makeUpdateHarness({
        content: replacementBody,
        frontmatter: { title: "Replacement" },
      });
      const original = harness.file("Literature/Original.md");
      let currentFile = original;
      const preparation = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      harness.deps.noteIndex.whenIndexed = () => {
        started.resolve();
        return preparation.promise;
      };
      const unavailable = new Error("Originating note changed");
      const updating = createNoteFeature(harness.deps).updateNote(original, {
        indexedKey: "ABC23456",
        scope,
        beforeWrite: () => {
          if (currentFile !== original) throw unavailable;
        },
      });
      const refused = expect(updating).rejects.toBe(unavailable);
      await started.promise;
      currentFile = makeFile(original.path);
      preparation.resolve();
      await refused;
      expect(harness.content()).toBe(replacementBody);
      expect(harness.frontmatter()).toEqual({
        [FIELD_ZOTERO_KEY]: "ABC23456",
        title: "Replacement",
      });
    },
  );

  it("leaves both the Properties block and the body when the session refuses the write", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("BODY"),
      frontmatter: { title: "Personal title" },
    });
    const unavailable = new Error("Originating note changed");
    await expect(
      createNoteFeature(harness.deps).updateNote(
        harness.file("Literature/Original.md"),
        {
          indexedKey: "ABC23456",
          beforeWrite: () => {
            throw unavailable;
          },
        },
      ),
    ).rejects.toBe(unavailable);
    expect(harness.content()).toBe(formatManagedRegion("BODY"));
    expect(harness.frontmatter()).toEqual({
      [FIELD_ZOTERO_KEY]: "ABC23456",
      title: "Personal title",
    });
  });

  it.each(["full", "metadata"] as const)(
    "refuses a note that no longer carries the Zotero key (%s)",
    async (scope) => {
      const harness = makeUpdateHarness({
        content: formatManagedRegion("BODY"),
        frontmatter: {
          [FIELD_ZOTERO_KEY]: "QTHER234",
          title: "Personal title",
        },
      });
      seedItem(
        harness.deps.db.client,
        makeItem({
          itemID: 2,
          key: "ABC23456",
          indexedKey: "ABC23456",
          title: "A Study",
          citationKey: "smith2024",
        }),
      );
      const result = await createNoteFeature(harness.deps).updateNote(
        harness.file("Literature/Original.md"),
        { indexedKey: "ABC23456", scope },
      );
      expect(result).toEqual({
        bodyUpdated: false,
        duplicateRegionCount: 0,
        diagnostic: {
          code: "literature-note-key-changed",
          hint: anyOf(String),
          indexedKey: "ABC23456",
          path: "Literature/Original.md",
        },
      });
      expect(harness.content()).toBe(formatManagedRegion("BODY"));
      expect(harness.frontmatter()).toEqual({
        [FIELD_ZOTERO_KEY]: "QTHER234",
        title: "Personal title",
      });
    },
  );

  it("gates a stamped added Profile while legacy conversion is pending", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        "note.template-conversion-pending": true,
        profiles: [{ id: profileId, label: "Books" }],
      },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
      diagnostic: {
        code: "literature-note-template-conversion-required",
        hint: stringContaining("Convert"),
        profileId,
        path: "Books/Root.md",
      },
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("reports a Profile conflict for a requested Profile against an unconfigured stamped id", async () => {
    const stampedId = "Rz9Wm4YfH6Kd" as ProfileId;
    const requestedId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: `Books (${stampedId})` },
      settings: {
        profiles: [{ id: requestedId, label: "Papers" }],
      },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456", profile: requestedId },
    );

    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
      diagnostic: {
        code: "literature-note-profile-conflict",
        hint: stringContaining("Follow"),
        indexedKey: "ABC23456",
        path: "Books/Root.md",
        existingProfile: stampedId,
        requestedProfile: requestedId,
      },
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("follows the stamped Profile and refreshes its citation-style binding", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        profiles: [
          {
            id: profileId,
            label: "Books",
            bindings: {
              "note.literature-folder": "Books",
              "citation.references-style": "apa",
            },
          },
        ],
      },
    });

    await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.frontmatter()).toMatchObject({
      [FIELD_ZOTERO_KEY]: "ABC23456",
      [FIELD_LITERATURE_NOTE_PROFILE]: "Books (Bk3Qn7XvT2Lp)",
      [FIELD_CITATION_STYLE]: "apa",
    });
  });

  it("resolves a stale hint by its ID and refreshes it to the current label", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: {
        [FIELD_LITERATURE_NOTE_PROFILE]: `Reading notes (${profileId})`,
      },
      settings: {
        profiles: [
          {
            id: profileId,
            label: "Books",
            bindings: { "citation.references-style": "apa" },
          },
        ],
      },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result.diagnostic).toBeUndefined();
    expect(harness.frontmatter()).toMatchObject({
      [FIELD_LITERATURE_NOTE_PROFILE]: "Books (Bk3Qn7XvT2Lp)",
      [FIELD_CITATION_STYLE]: "apa",
    });
  });

  it("refuses a hint-only stamp instead of matching it to a label", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: "Reading notes" },
      settings: {
        profiles: [{ id: "Bk3Qn7XvT2Lp" as ProfileId, label: "Reading notes" }],
      },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
      diagnostic: {
        code: "unknown-literature-note-profile",
        recovery: { action: "switch-profile" },
        hint: stringContaining("Switch profile..."),
        stamp: "Reading notes",
        path: "Literature/Root.md",
      },
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("removes zotlit-csl when the stamped Profile selects the built-in style", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: {
        [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
        [FIELD_CITATION_STYLE]: "apa",
      },
      settings: {
        profiles: [
          {
            id: profileId,
            label: "Books",
            bindings: { "citation.references-style": null },
          },
        ],
      },
    });

    await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.frontmatter()).not.toHaveProperty(FIELD_CITATION_STYLE);
  });

  it("inherits omitted Profile bindings from the main settings", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        "citation.references-style": "apa",
        profiles: [
          {
            id: profileId,
            label: "Books",
            bindings: { "note.literature-folder": "Books" },
          },
        ],
      },
    });
    const prepare = vi.fn<NonNullable<TestDeps["excerptImages"]>>(() => ({
      annotationImageLink: () => null,
      hasDraft: () => false,
      prepare: Effect.void,
      summary: () => ({ zotero: 0, unchecked: 0, unavailable: 0 }),
    }));
    harness.deps.excerptImages = prepare;

    await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({
        settings: objectContaining({
          "note.literature-folder": "Books",
          "citation.references-style": "apa",
        }),
      }),
    );
  });

  it("renders only the stamped Profile document Managed Block on update", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: `User prefix\n${formatManagedRegion("OLD")}\nUser suffix`,
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        profiles: [
          {
            id: profileId,
            label: "Books",
            document: "books.md",
          },
        ],
      },
    });
    const document = makeDocumentTemplate({
      updateRegion: formatManagedRegion("BOOK UPDATE"),
    });
    harness.deps.template.getLiteratureNoteTemplate = () => document;

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(
      `User prefix\n${formatManagedRegion("BOOK UPDATE")}\nUser suffix`,
    );
    expect(document.renderForUpdate).toHaveBeenCalledOnce();
    expect(document.renderForCreate).not.toHaveBeenCalled();
    expect(harness.renderContent).not.toHaveBeenCalled();
    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
  });

  it.each([
    {
      what: "update",
      run: (harness: UpdateHarness) =>
        createNoteFeature(harness.deps).updateNote(
          harness.file("Books/Root.md"),
          { indexedKey: "ABC23456" },
        ),
      render: "renderForUpdate" as const,
    },
    {
      what: "overwrite",
      run: (harness: UpdateHarness) =>
        createNoteFeature(harness.deps).overwriteNote(
          harness.file("Books/Root.md"),
          "ABC23456",
        ),
      render: "renderForCreate" as const,
    },
  ])(
    "writes neither properties nor body when an $what renders through a missing Shared Partial",
    async ({ run, render }) => {
      const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
      const original = `User prefix\n${formatManagedRegion("OLD")}\nUser suffix`;
      const harness = makeUpdateHarness({
        content: original,
        frontmatter: {
          [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
          title: "Old title",
        },
        settings: {
          profiles: [{ id: profileId, label: "Books", document: "books.md" }],
        },
      });
      const document = makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter([
          { key: "title", merge: "replace", expr: "zt.title" },
        ]),
      });
      document[render].mockImplementation(() => {
        throw new MissingTemplateError("venue-line");
      });
      harness.deps.template.getLiteratureNoteTemplate = () => document;

      await expect(run(harness)).rejects.toMatchObject({
        name: "MissingTemplateError",
        templateName: "venue-line",
      });

      expect(harness.content()).toBe(original);
      expect(harness.frontmatter()).toEqual({
        [FIELD_ZOTERO_KEY]: "ABC23456",
        [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
        title: "Old title",
      });
    },
  );

  it("uses document Managed Frontmatter in entry order and preserves other keys", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: {
        unmanaged: "keep",
        title: "Old title",
        [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
      },
      settings: {
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      },
    });
    Object.defineProperty(harness.deps.template, "frontmatterFields", {
      get: () => {
        throw new Error("Document fields must not read the legacy field set");
      },
    });
    const document = makeDocumentTemplate({
      frontmatter: compileDocumentFrontmatter([
        { key: "title", merge: "replace", expr: "zt.title" },
        {
          key: "tags",
          merge: "replace",
          value: [{ $eval: "zt.title" }],
        },
        { key: "label", merge: "replace", js: "zt.title + '!'" },
      ]),
    });
    harness.deps.template.getLiteratureNoteTemplate = () => document;

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result.diagnostic).toBeUndefined();
    expect(harness.frontmatter()).toEqual({
      unmanaged: "keep",
      title: "A Study",
      [FIELD_LITERATURE_NOTE_PROFILE]: "Books (Bk3Qn7XvT2Lp)",
      tags: ["A Study"],
      label: "A Study!",
      [FIELD_ZOTERO_KEY]: "ABC23456",
    });
    expect(harness.frontmatter()).not.toHaveProperty("legacy-only");
  });

  it("uses document Managed Frontmatter for a metadata-only update", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const original = `prefix\n${formatManagedRegion("OLD")}\nsuffix`;
    const harness = makeUpdateHarness({
      content: original,
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      },
    });
    harness.deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter([
          { key: "title", merge: "replace", expr: "zt.title" },
        ]),
      });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456", scope: "metadata" },
    );

    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
    expect(harness.content()).toBe(original);
    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(harness.frontmatter()).toMatchObject({
      title: "A Study",
      [FIELD_ZOTERO_KEY]: "ABC23456",
      [FIELD_LITERATURE_NOTE_PROFILE]: "Books (Bk3Qn7XvT2Lp)",
    });
  });

  it("refuses every document field when a js entry is inert", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: {
        status: "reading",
        [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
      },
      settings: {
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      },
    });
    harness.deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter(
          [
            {
              key: "broken-expr",
              merge: "replace",
              expr: "zt.title | flatten",
            },
            { key: "scripted", merge: "replace", js: "zt.title" },
          ],
          false,
        ),
      });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result.diagnostic).toMatchObject({
      code: "managed-frontmatter-refused",
      failures: [
        {
          field: "broken-expr",
          message: anyOf(String),
          hint: anyOf(String),
        },
        {
          field: "scripted",
          message: anyOf(String),
          hint: anyOf(String),
        },
      ],
    });
    expect(harness.frontmatter()).toEqual({
      [FIELD_ZOTERO_KEY]: "ABC23456",
      status: "reading",
      [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("collects document field errors and leaves the whole note untouched", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: {
        status: "reading",
        [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
      },
      settings: {
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      },
    });
    harness.deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter([
          { key: "broken-expr", merge: "replace", expr: "zt.title | flatten" },
          {
            key: "broken-value",
            merge: "replace",
            value: { $eval: "10 ** 400" },
          },
          { key: "working", merge: "replace", expr: "zt.title" },
          { merge: "replace", value: { "${'zotero-key'}": "bad" } },
          { merge: "replace", value: null },
          { merge: "replace", js: "({ invalid: undefined })" },
        ]),
      });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result.diagnostic).toMatchObject({
      code: "managed-frontmatter-refused",
      failures: [
        {
          field: "broken-expr",
          message: anyOf(String),
          hint: anyOf(String),
        },
        {
          field: "broken-value",
          message: anyOf(String),
          hint: anyOf(String),
        },
        {
          field: "'zotero-key' (entry #4)",
          message: stringContaining("'zotero-key' (entry #4)"),
          hint: anyOf(String),
        },
        {
          field: "entry #5",
          message: stringContaining("entry #5"),
          hint: anyOf(String),
        },
        {
          field: "'invalid' (entry #6)",
          message: stringContaining("'invalid' (entry #6)"),
          hint: anyOf(String),
        },
      ],
    });
    expect(harness.frontmatter()).toEqual({
      [FIELD_ZOTERO_KEY]: "ABC23456",
      status: "reading",
      [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it.each([
    ["replace", false],
    ["append", true],
    ["keep", true],
  ] as const)(
    "applies an absent document value under %s",
    async (merge, preserved) => {
      const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
      const harness = makeUpdateHarness({
        content: formatManagedRegion("OLD"),
        frontmatter: {
          conditional: "existing",
          [FIELD_LITERATURE_NOTE_PROFILE]: profileId,
        },
        settings: {
          profiles: [{ id: profileId, label: "Books", document: "books.md" }],
        },
      });
      harness.deps.template.getLiteratureNoteTemplate = () =>
        makeDocumentTemplate({
          frontmatter: compileDocumentFrontmatter([
            {
              key: "conditional",
              merge,
              value: { $if: "false" },
            },
          ]),
        });

      const result = await createNoteFeature(harness.deps).updateNote(
        harness.file("Books/Root.md"),
        { indexedKey: "ABC23456" },
      );

      expect(result.diagnostic).toBeUndefined();
      expect(Object.hasOwn(harness.frontmatter(), "conditional")).toBe(
        preserved,
      );
      expect(harness.frontmatter().conditional).toBe(
        preserved ? "existing" : undefined,
      );
    },
  );

  it("updates only frontmatter for a Profile document without a Managed Block", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: "Static user-owned body",
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        profiles: [
          {
            id: profileId,
            label: "Books",
            document: "static.md",
          },
        ],
      },
    });
    const document = makeDocumentTemplate({ hasManagedBlock: false });
    harness.deps.template.getLiteratureNoteTemplate = () => document;

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe("Static user-owned body");
    expect(harness.frontmatter()).toMatchObject({
      [FIELD_ZOTERO_KEY]: "ABC23456",
    });
    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(document.renderForUpdate).not.toHaveBeenCalled();
    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
    });
  });

  it("refuses a body update when the stamped Profile document is missing", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
      settings: {
        profiles: [
          {
            id: profileId,
            label: "Books",
            document: "missing.md",
          },
        ],
      },
    });
    harness.deps.template.getLiteratureNoteTemplate = () => undefined;

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Books/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
      diagnostic: {
        code: "missing-literature-note-template",
        hint: stringContaining("clear"),
        document: "missing.md",
        path: "Books/Root.md",
      },
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown Profile stamp without touching the note", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
      diagnostic: {
        code: "unknown-literature-note-profile",
        recovery: { action: "switch-profile" },
        hint: stringContaining("Switch profile..."),
        stamp: profileId,
        path: "Literature/Root.md",
      },
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("refuses a note stamped with the selector text itself, never treating it as the default Profile", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: "default" },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result).toEqual({
      bodyUpdated: false,
      duplicateRegionCount: 0,
      diagnostic: {
        code: "unknown-literature-note-profile",
        recovery: { action: "switch-profile" },
        hint: stringContaining("Switch profile..."),
        stamp: "default",
        path: "Literature/Root.md",
      },
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it.effect(
    "switches the stamp after consent and leaves managed content for the next update",
    () =>
      Effect.gen(function* () {
        const oldProfileId = "Bk3Qn7XvT2Lp" as ProfileId;
        const newProfileId = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: `My notes\n${formatManagedRegion("OLD")}\nMy conclusion`,
          frontmatter: {
            [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId,
            [FIELD_CITATION_STYLE]: "apa",
          },
          settings: {
            profiles: [
              { id: oldProfileId, label: "Books" },
              {
                id: newProfileId,
                label: "Papers",
                bindings: { "citation.references-style": "ieee" },
              },
            ],
          },
        });

        const result = yield* createNoteFeature(
          harness.deps,
        ).service.switchNoteProfile(harness.file("Books/Root.md"), {
          profile: newProfileId,
        });

        expect(result.diagnostic).toBeUndefined();
        expect(harness.frontmatter()).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: "Papers (Rz9Wm4YfH6Kd)",
          [FIELD_CITATION_STYLE]: "apa",
        });
        expect(harness.content()).toBe(
          `My notes\n${formatManagedRegion("OLD")}\nMy conclusion`,
        );
      }),
  );

  it.effect(
    "moves the existing basename through the file manager only with consent",
    () =>
      Effect.gen(function* () {
        const target = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: "My notes",
          settings: {
            profiles: [
              {
                id: target,
                label: "Papers",
                bindings: { "note.literature-folder": "Research/Papers" },
              },
            ],
          },
        });
        const file = harness.file("Books/My chosen name.md");
        const rename = vi.fn(async (_file: TFile, path: string) => {
          harness.host.vault.renameFile(file.path, path);
        });
        harness.deps.app.fileManager.renameFile = rename;
        const feature = createNoteFeature(harness.deps);
        yield* feature.service.switchNoteProfile(file, {
          profile: target,
        });
        expect(rename).not.toHaveBeenCalled();
        yield* feature.service.switchNoteProfile(file, {
          profile: target,
          move: true,
        });
        expect(rename).toHaveBeenCalledWith(
          file,
          "Research/Papers/My chosen name.md",
        );
        expect(file.path).toBe("Research/Papers/My chosen name.md");
        expect(harness.content()).toBe("My notes");
      }),
  );

  it.effect(
    "keeps the note's subfolders under the target Profile's folder in the preview and the move",
    () =>
      Effect.gen(function* () {
        const target = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: "My notes",
          frontmatter: { "zotero-key": "ABCD2345" },
          settings: {
            profiles: [
              {
                id: target,
                label: "Books",
                bindings: { "note.literature-folder": "books" },
              },
            ],
          },
        });
        const file = harness.file("Literature/2024/smith2024.md");
        harness.deps.app.fileManager.renameFile = async (_file, path) => {
          harness.host.vault.renameFile(file.path, path);
        };
        const feature = createNoteFeature(harness.deps);
        const plan = yield* feature.service.prepareProfileSwitch(file);
        expect(
          plan.profiles.find(({ selector }) => selector === target)?.path,
        ).toBe("books/2024/smith2024.md");
        yield* feature.service.switchNoteProfile(file, {
          profile: target,
          move: true,
        });
        expect(file.path).toBe("books/2024/smith2024.md");
        expect(harness.content()).toBe("My notes");
      }),
  );

  it.effect.each([
    {
      name: "a note outside its Profile's folder by file name",
      stamp: undefined,
      path: "Literature2/2024/smith2024.md",
      expected: "books/smith2024.md",
    },
    {
      name: "a note with an unresolved Profile stamp by file name",
      stamp: "Missing profile (Qw8Er5Ty2Ui9)",
      path: "Literature/2024/smith2024.md",
      expected: "books/smith2024.md",
    },
    {
      name: "a note from a vault-root folder with its full relative path",
      stamp: "Bk3Qn7XvT2Lp",
      path: "2024/smith2024.md",
      expected: "books/2024/smith2024.md",
    },
    {
      name: "an Imported Note with its subfolders under the Imported note folder",
      stamp: "Bk3Qn7XvT2Lp",
      noteKey: "NTE23456",
      path: "Imported/2024/Child.md",
      expected: "imports/2024/Child.md",
    },
  ])("moves $name", ({ stamp, noteKey, path, expected }) =>
    Effect.gen(function* () {
      const target = "Rz9Wm4YfH6Kd" as ProfileId;
      const harness = makeUpdateHarness({
        content: "My notes",
        frontmatter: {
          ...(noteKey
            ? { "zotero-note-key": noteKey }
            : { "zotero-key": "ABCD2345" }),
          ...(stamp && { [FIELD_LITERATURE_NOTE_PROFILE]: stamp }),
        },
        settings: {
          profiles: [
            {
              id: "Bk3Qn7XvT2Lp" as ProfileId,
              label: "Root",
              bindings: {
                "note.literature-folder": "/",
                "note.import-folder": "Imported",
              },
            },
            {
              id: target,
              label: "Books",
              bindings: {
                "note.literature-folder": "books",
                "note.import-folder": "imports",
              },
            },
          ],
        },
      });
      const file = harness.file(path);
      harness.deps.app.fileManager.renameFile = async (_file, path) => {
        harness.host.vault.renameFile(file.path, path);
      };
      const feature = createNoteFeature(harness.deps);
      const plan = yield* feature.service.prepareProfileSwitch(file);
      expect(
        plan.profiles.find(({ selector }) => selector === target)?.path,
      ).toBe(expected);
      yield* feature.service.switchNoteProfile(file, {
        profile: target,
        move: true,
      });
      expect(file.path).toBe(expected);
    }),
  );

  it.effect(
    "stamps a moved note when an interrupt reaches its pending move",
    () =>
      Effect.gen(function* () {
        const target = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: "My notes",
          frontmatter: { "zotero-key": "ABCD2345" },
          settings: {
            profiles: [
              {
                id: target,
                label: "Papers",
                bindings: { "note.literature-folder": "Research/Papers" },
              },
            ],
          },
        });
        const file = harness.file("Books/My chosen name.md");
        const started = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        harness.deps.app.fileManager.renameFile = async (_file, path) => {
          started.resolve();
          await held.promise;
          harness.host.vault.renameFile(file.path, path);
        };
        const feature = createNoteFeature(harness.deps);

        const switching = yield* feature.service
          .switchNoteProfile(file, { profile: target, move: true })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => started.promise);
        const interrupting = yield* Fiber.interrupt(switching).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        held.resolve();
        yield* Fiber.join(interrupting);

        expect(file.path).toBe("Research/Papers/My chosen name.md");
        expect(harness.frontmatter()).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: `Papers (${target})`,
        });
      }),
  );

  it.effect("offers no move when the target path equals the current path", () =>
    Effect.gen(function* () {
      const target = "Rz9Wm4YfH6Kd" as ProfileId;
      const harness = makeUpdateHarness({
        content: "My notes",
        frontmatter: { "zotero-key": "ABCD2345" },
        settings: {
          profiles: [
            {
              id: target,
              label: "Papers",
              bindings: { "note.literature-folder": "Literature" },
            },
          ],
        },
      });
      const file = harness.file("Literature/2024/smith2024.md");
      const rename = vi.fn();
      harness.deps.app.fileManager.renameFile = rename;
      const feature = createNoteFeature(harness.deps);
      const plan = yield* feature.service.prepareProfileSwitch(file);
      expect(
        plan.profiles.find(({ selector }) => selector === target)?.path,
      ).toBe(file.path);
      yield* feature.service.switchNoteProfile(file, {
        profile: target,
        move: true,
      });
      expect(rename).not.toHaveBeenCalled();
      expect(file.path).toBe("Literature/2024/smith2024.md");
    }),
  );

  it("lists the Imported Notes that belong to one Zotero item", async () => {
    const first = makeFile("Imported/First.md");
    const second = makeFile("Imported/Second.md");
    const harness = makeUpdateHarness({ content: formatManagedRegion("OLD") });
    seedChildNotes(harness.deps.db.client, 1, [
      "NTEB2345",
      "NTEC2345",
      "NTEGNE23",
    ]);
    harness.deps.noteIndex.getImportedNoteByNoteKey = (key) =>
      key === "NTEB2345" ? [first] : key === "NTEC2345" ? [second] : [];

    await expect(
      createNoteFeature(harness.deps).getImportedNotesForItem("ABC23456"),
    ).resolves.toEqual([first, second]);
  });

  it.effect(
    "prepares current Profile, real Imported Notes and switch paths that keep the existing name",
    () =>
      Effect.gen(function* () {
        const books = "Bk3Qn7XvT2Lp" as ProfileId;
        const papers = "Rz9Wm4YfH6Kd" as ProfileId;
        const imported = makeFile("Imported/First.md");
        const harness = makeUpdateHarness({
          content: "My content",
          frontmatter: {
            [FIELD_LITERATURE_NOTE_PROFILE]: books,
            "zotero-key": "ABCD2345",
          },
          settings: {
            profiles: [
              {
                id: books,
                label: "Books",
                bindings: { "note.literature-folder": "Books" },
              },
              {
                id: papers,
                label: "Papers",
                bindings: {
                  "note.literature-folder": "Research/Papers",
                  "citation.references-style": "ieee",
                },
              },
            ],
          },
        });
        seedChildNotes(harness.deps.db.client, 1, ["NTEB2345", "NTEGNE23"]);
        harness.deps.noteIndex.getImportedNoteByNoteKey = (key) =>
          key === "NTEB2345" ? [imported] : [];
        const plan = yield* createNoteFeature(
          harness.deps,
        ).service.prepareProfileSwitch(harness.file("Books/My title.md"));
        expect(plan.current).toMatchObject({ selector: books, label: "Books" });
        expect(plan.importedNotes).toEqual([imported]);
        expect(plan.profiles).toMatchObject([
          {
            selector: "default",
            folder: "Literature",
            path: "Literature/My title.md",
          },
          { selector: books, folder: "Books", path: "Books/My title.md" },
          {
            selector: papers,
            folder: "Research/Papers",
            citationStyle: "ieee",
            path: "Research/Papers/My title.md",
          },
        ]);
        expect(harness.processMock).not.toHaveBeenCalled();
      }),
  );

  it.effect.each(["missing item"])(
    "recovers the existing Literature Note with %s",
    (failure) =>
      Effect.gen(function* () {
        const target = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: "My preserved reading notes",
          frontmatter: {
            "zotero-key": "ABCD2345",
            [FIELD_LITERATURE_NOTE_PROFILE]: "Missing profile (Qw8Er5Ty2Ui9)",
          },
          settings: { profiles: [{ id: target, label: "Papers" }] },
        });
        if (failure === "missing item")
          forgetItem(harness.deps.db.client, "ABCD2345");
        else
          harness.deps.zoteroReads = {
            ...harness.deps.zoteroReads,
            snapshot: Effect.fail(
              DbUnavailable.make({ message: "Database unavailable" }),
            ),
          };
        const file = harness.file("Literature/Paper.md");
        const feature = createNoteFeature(harness.deps);
        const plan = yield* feature.service.prepareProfileSwitch(file);
        expect(plan.importedNotes).toBeNull();
        expect(plan.current.selector).toBeUndefined();
        expect(plan.profiles.map(({ selector }) => selector)).toEqual([
          "default",
          target,
        ]);
        const result = yield* feature.service.switchNoteProfile(file, {
          profile: target,
        });
        expect(result.diagnostic).toBeUndefined();
        expect(harness.frontmatter()[FIELD_LITERATURE_NOTE_PROFILE]).toBe(
          "Papers (Rz9Wm4YfH6Kd)",
        );
        expect(harness.content()).toBe("My preserved reading notes");
      }),
  );

  it.effect(
    "re-stamps an opted-in Imported Note family after the Literature Note switch",
    () =>
      Effect.gen(function* () {
        const oldProfileId = "Bk3Qn7XvT2Lp" as ProfileId;
        const newProfileId = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: formatManagedRegion("OLD"),
          frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId },
          settings: {
            profiles: [
              { id: oldProfileId, label: "Books" },
              { id: newProfileId, label: "Papers" },
            ],
          },
        });
        const file = harness.file("Books/Root.md");
        const imported = [
          harness.file("Imported/First.md"),
          harness.file("Imported/Second.md"),
        ];
        const result = yield* createNoteFeature(
          harness.deps,
        ).service.switchNoteProfile(file, {
          profile: newProfileId,
          importedNotes: imported,
        });

        expect(result.diagnostic).toBeUndefined();
        expect(harness.processMock.mock.calls.map(([file]) => file)).toEqual(
          expect.arrayContaining(imported),
        );
      }),
  );

  it.effect(
    "recovers an Imported Note directly with its import folder and no parent Literature Note",
    () =>
      Effect.gen(function* () {
        const target = "Rz9Wm4YfH6Kd" as ProfileId;
        const harness = makeUpdateHarness({
          content: "Imported body",
          frontmatter: {
            "zotero-note-key": "NTE23456",
            [FIELD_LITERATURE_NOTE_PROFILE]: "Missing profile (Qw8Er5Ty2Ui9)",
          },
          settings: {
            profiles: [
              {
                id: target,
                label: "Papers",
                bindings: {
                  "note.import-folder": "Imported/Papers",
                  "note.literature-folder": "Literature/Papers",
                },
              },
            ],
          },
        });
        harness.deps.zoteroReads = {
          ...harness.deps.zoteroReads,
          snapshot: cannotFail(
            "Recovery must not need a parent lookup",
            "snapshot was read",
          ),
        };
        const file = harness.file("Imports/Child.md");
        harness.deps.app.fileManager.renameFile = async (_file, path) => {
          harness.host.vault.renameFile(file.path, path);
        };
        const feature = createNoteFeature(harness.deps);
        const plan = yield* feature.service.prepareProfileSwitch(file);
        expect(plan.imported).toBe(true);
        expect(plan.importedNotes).toEqual([]);
        expect(
          plan.profiles.find(({ selector }) => selector === target),
        ).toMatchObject({
          folder: "Imported/Papers",
          path: "Imported/Papers/Child.md",
        });
        yield* feature.service.switchNoteProfile(file, {
          profile: target,
          move: true,
        });
        expect(file.path).toBe("Imported/Papers/Child.md");
        expect(harness.frontmatter()[FIELD_LITERATURE_NOTE_PROFILE]).toBe(
          "Papers (Rz9Wm4YfH6Kd)",
        );
        expect(harness.content()).toBe("Imported body");
      }),
  );

  it.effect(
    "does not re-stamp the Imported Note family when the Literature Note switch is refused",
    () =>
      Effect.gen(function* () {
        const newProfileId = "Rz9Wm4YfH6Kd" as ProfileId;
        const imported = makeFile("Imported/First.md");
        const harness = makeUpdateHarness({
          content: formatManagedRegion("OLD"),
          settings: {
            profiles: [{ id: newProfileId, label: "Papers" }],
            "note.template-conversion-pending": true,
          },
        });

        const result = yield* createNoteFeature(
          harness.deps,
        ).service.switchNoteProfile(harness.file("Literature/Root.md"), {
          profile: newProfileId,
          importedNotes: [imported],
        });

        expect(result.diagnostic?.code).toBe(
          "literature-note-template-conversion-required",
        );
        expect(harness.processMock).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "restores all live note stamps and the original path when one family write fails",
    () =>
      Effect.gen(function* () {
        const oldProfileId = "Bk3Qn7XvT2Lp" as ProfileId;
        const newProfileId = "Rz9Wm4YfH6Kd" as ProfileId;
        const editedStamp = "Aa2Wm4YfH6Kd";
        const harness = makeUpdateHarness({
          content: formatManagedRegion("OLD"),
          frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId },
          settings: {
            profiles: [
              { id: oldProfileId, label: "Books" },
              {
                id: newProfileId,
                label: "Papers",
                bindings: { "note.literature-folder": "Papers" },
              },
            ],
          },
        });
        const literature = harness.file("Literature/2024/Root.md");
        const imported = [
          harness.file("Imported/First.md"),
          harness.file("Imported/Second.md"),
        ] as const;
        const { metadataCache, vault } = harness.host;
        const view = harness.host.openInEditor(imported[0]);
        view.edit(view.getViewData().replace(oldProfileId, editedStamp));
        expect(
          metadataCache.getFileCache(imported[0])?.frontmatter,
        ).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId,
        });
        const properties = (file: TFile) =>
          parseFrontMatter(vault.contents.get(file.path)!);
        const write = vault.modifyFile.bind(vault);
        let failed = false;
        vi.spyOn(vault, "modifyFile").mockImplementation((path, content) => {
          write(path, content);
          if (path === imported[1].path && !failed) {
            failed = true;
            throw new Error("frontmatter write failed");
          }
        });
        const rename = vi.fn(async (file: TFile, path: string) => {
          vault.renameFile(file.path, path);
        });
        harness.deps.app.fileManager.renameFile = rename;

        const error = yield* Effect.flip(
          createNoteFeature(harness.deps).service.switchNoteProfile(
            literature,
            {
              profile: newProfileId,
              importedNotes: imported,
              move: true,
            },
          ),
        );
        expect(plainNoteError(error)).toMatchObject({
          message: "frontmatter write failed",
        });

        expect(literature.path).toBe("Literature/2024/Root.md");
        expect(rename.mock.calls.map(([, path]) => path)).toEqual([
          "Papers/2024/Root.md",
          "Literature/2024/Root.md",
        ]);
        expect(properties(literature)).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId,
        });
        expect(parseFrontMatter(view.getViewData())).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: editedStamp,
        });
        expect(properties(imported[0])).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: editedStamp,
        });
        expect(properties(imported[1])).toMatchObject({
          [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId,
        });
      }),
  );

  it.effect("keeps the previous stamp when a requested folder move fails", () =>
    Effect.gen(function* () {
      const oldProfileId = "Bk3Qn7XvT2Lp" as ProfileId;
      const newProfileId = "Rz9Wm4YfH6Kd" as ProfileId;
      const harness = makeUpdateHarness({
        content: formatManagedRegion("OLD"),
        frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: oldProfileId },
        settings: {
          profiles: [
            { id: oldProfileId, label: "Books" },
            { id: newProfileId, label: "Papers" },
          ],
        },
      });
      harness.deps.app.fileManager.renameFile = vi.fn(async () => {
        throw new Error("destination exists");
      });

      const error = yield* Effect.flip(
        createNoteFeature(harness.deps).service.switchNoteProfile(
          harness.file("Books/Root.md"),
          { profile: newProfileId, move: true },
        ),
      );
      expect(plainNoteError(error)).toMatchObject({
        message: "destination exists",
      });

      expect(harness.frontmatter()[FIELD_LITERATURE_NOTE_PROFILE]).toBe(
        oldProfileId,
      );
      expect(harness.processMock).not.toHaveBeenCalled();
    }),
  );

  it("preserves user content outside the managed region, replacing only the region body", async () => {
    const prefix = "# My reading notes\n\nSome prose I wrote above.\n\n";
    const suffix = "\n\n## My thoughts\n\nMore prose I wrote below.";
    const harness = makeUpdateHarness({
      content: `${prefix}${formatManagedRegion("OLD rendered body")}${suffix}`,
      renderedRegion: formatManagedRegion("NEW rendered body"),
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(
      `${prefix}${formatManagedRegion("NEW rendered body")}${suffix}`,
    );
    expect(harness.content().startsWith(prefix)).toBe(true);
    expect(harness.content().endsWith(suffix)).toBe(true);
    expect(harness.content()).not.toContain("OLD rendered body");
    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
  });

  it("preserves CRLF user content around the region", async () => {
    const prefix = "# Title\r\n\r\nUser prose.\r\n";
    const suffix = "\r\nTrailing user prose.\r\n";
    const harness = makeUpdateHarness({
      content: `${prefix}${formatManagedRegion("OLD")}${suffix}`,
      renderedRegion: formatManagedRegion("NEW"),
    });

    await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(
      `${prefix}${formatManagedRegion("NEW")}${suffix}`,
    );
  });

  it("leaves the body untouched for scope 'metadata' while refreshing frontmatter", async () => {
    const original = `prefix\n${formatManagedRegion("OLD")}\nsuffix`;
    const harness = makeUpdateHarness({
      content: original,
      frontmatter: { status: "reading" },
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456", scope: "metadata" },
    );

    expect(harness.content()).toBe(original);
    expect(harness.renderContent).not.toHaveBeenCalled();
    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(harness.frontmatter()).toEqual({
      status: "reading",
      [FIELD_ZOTERO_KEY]: "ABC23456",
    });
    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
  });

  it("writes the Properties with the body while the metadata cache has not parsed the note", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { title: "Old title" },
      frontmatterFields: compileFrontmatterFields(
        [
          {
            key: "title",
            expr: "zt.title",
            merge: "replace",
            language: "liquid",
          },
        ],
        {
          liquid: createLiquidEngine(),
          javascript: grantJavaScriptTemplates(),
        },
      ).compiled,
    });
    harness.host.metadataCache.hold();

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
    expect(harness.content()).toBe(formatManagedRegion("NEW BODY"));
    expect(harness.frontmatter()).toMatchObject({
      [FIELD_ZOTERO_KEY]: "ABC23456",
      title: "A Study",
    });
    expect(harness.processMock).toHaveBeenCalledOnce();
  });

  it("writes an open note through its editor, keeping the unsaved text", async () => {
    const harness = makeUpdateHarness({ content: formatManagedRegion("OLD") });
    const file = harness.file("Literature/Root.md");
    const view = harness.host.openInEditor(file);
    view.edit(`${view.getViewData()}\nAn unsaved thought`);
    const save = vi.spyOn(view, "save");

    const result = await createNoteFeature(harness.deps).updateNote(file, {
      indexedKey: "ABC23456",
    });

    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
    expect(harness.content()).toBe(
      `${formatManagedRegion("NEW BODY")}\nAn unsaved thought`,
    );
    expect(save).toHaveBeenCalledOnce();
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("refuses an open note whose editor text no longer carries the Zotero key", async () => {
    const harness = makeUpdateHarness({ content: formatManagedRegion("OLD") });
    const file = harness.file("Literature/Root.md");
    const view = harness.host.openInEditor(file);
    view.edit(view.getViewData().replace("ABC23456", "QTHER234"));
    const save = vi.spyOn(view, "save");
    const edited = view.getViewData();

    const result = await createNoteFeature(harness.deps).updateNote(file, {
      indexedKey: "ABC23456",
    });

    expect(result.diagnostic?.code).toBe("literature-note-key-changed");
    expect(view.getViewData()).toBe(edited);
    expect(save).not.toHaveBeenCalled();
    expect(harness.content()).toBe(formatManagedRegion("OLD"));
  });

  describe("a Profile stamp the metadata cache has not caught up with", () => {
    const books = "Bk3Qn7XvT2Lp" as ProfileId;
    const papers = "Rz9Wm4YfH6Kd" as ProfileId;

    function stampedHarness() {
      const harness = makeUpdateHarness({
        content: formatManagedRegion("OLD"),
        frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: `Books (${books})` },
      });
      harness.deps.profile = profileReader(
        {
          ...Effect.runSync(makeSettings().current),
          profiles: [
            { id: books, label: "Books" },
            { id: papers, label: "Papers" },
          ],
        },
        harness.host.metadataCache,
      );
      return harness;
    }

    it("refuses an open note whose unsaved text switched its Profile", async () => {
      const harness = stampedHarness();
      const file = harness.file("Literature/Root.md");
      const view = harness.host.openInEditor(file);
      view.edit(
        view.getViewData().replace(`Books (${books})`, `Papers (${papers})`),
      );
      const edited = view.getViewData();
      const save = vi.spyOn(view, "save");

      const result = await createNoteFeature(harness.deps).updateNote(file, {
        indexedKey: "ABC23456",
      });

      expect(result.diagnostic?.code).toBe("literature-note-profile-changed");
      expect(view.getViewData()).toBe(edited);
      expect(save).not.toHaveBeenCalled();
      expect(harness.content()).toBe(formatManagedRegion("OLD"));
    });

    it("refuses a note whose Profile switch the cache has not parsed", async () => {
      const harness = stampedHarness();
      const file = harness.file("Literature/Root.md");
      harness.host.metadataCache.hold();
      harness.host.vault.modifyFile(
        file.path,
        harness.host
          .text(file.path)!
          .replace(`Books (${books})`, `Papers (${papers})`),
      );
      const switched = harness.host.text(file.path);

      const result = await createNoteFeature(harness.deps).updateNote(file, {
        indexedKey: "ABC23456",
      });

      expect(result.diagnostic?.code).toBe("literature-note-profile-changed");
      expect(harness.host.text(file.path)).toBe(switched);
    });

    it("updates a note whose stamp changed only its Profile hint", async () => {
      const harness = stampedHarness();
      const file = harness.file("Literature/Root.md");
      harness.host
        .openInEditor(file)
        .edit(
          harness.host
            .text(file.path)!
            .replace(`Books (${books})`, `My books (${books})`),
        );

      const result = await createNoteFeature(harness.deps).updateNote(file, {
        indexedKey: "ABC23456",
      });

      expect(result.diagnostic).toBeUndefined();
      expect(harness.content()).toBe(formatManagedRegion("NEW BODY"));
    });
  });

  it("re-evaluates managed frontmatter fields and preserves unmanaged user keys", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: {
        status: "reading",
        [FIELD_ZOTERO_KEY]: "ABC23456",
        title: "Old title",
      },
      frontmatterFields: compileFrontmatterFields(
        [
          {
            key: "title",
            expr: "zt.title",
            merge: "replace",
            language: "liquid",
          },
        ],
        {
          liquid: createLiquidEngine(),
          javascript: grantJavaScriptTemplates(),
        },
      ).compiled,
    });

    await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.frontmatter()).toEqual({
      status: "reading",
      title: "A Study",
      [FIELD_ZOTERO_KEY]: "ABC23456",
    });
  });

  it("emits frontmatter-eval-failed with the skipped keys when a field expression throws", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatterFields: compileFrontmatterFields(
        [
          {
            key: "broken",
            expr: "zt.title.no.such",
            merge: "replace",
            language: "javascript",
          },
        ],
        {
          liquid: createLiquidEngine(),
          javascript: grantJavaScriptTemplates(),
        },
      ).compiled,
    });

    const feature = createNoteFeature(harness.deps);
    const events: { itemKey: string; fields: string[] }[] = [];
    feature.on("frontmatter-eval-failed", (payload) => events.push(payload));

    await feature.updateNote(harness.file("Literature/Root.md"), {
      indexedKey: "ABC23456",
    });

    expect(events).toEqual([{ itemKey: "ABC23456", fields: ["broken"] }]);
  });

  it("emits frontmatter-eval-failed once when the editor rejects the rewrite and the vault runs it again", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      renderedRegion: formatManagedRegion("NEW\r\nBODY"),
      frontmatterFields: compileFrontmatterFields(
        [
          {
            key: "broken",
            expr: "zt.title.no.such",
            merge: "replace",
            language: "javascript",
          },
        ],
        {
          liquid: createLiquidEngine(),
          javascript: grantJavaScriptTemplates(),
        },
      ).compiled,
    });
    const file = harness.file("Literature/Root.md");
    harness.host.openInEditor(file, { lineEndings: "lf" });
    const feature = createNoteFeature(harness.deps);
    const events: { itemKey: string; fields: string[] }[] = [];
    feature.on("frontmatter-eval-failed", (payload) => events.push(payload));

    await feature.updateNote(file, { indexedKey: "ABC23456" });

    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(
      events,
      "a Live Text rewrite can run twice, so it must not emit events",
    ).toEqual([{ itemKey: "ABC23456", fields: ["broken"] }]);
  });

  it("emits no frontmatter-eval-failed when every field expression succeeds", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatterFields: compileFrontmatterFields(
        [
          {
            key: "title",
            expr: "zt.title",
            merge: "replace",
            language: "liquid",
          },
        ],
        {
          liquid: createLiquidEngine(),
          javascript: grantJavaScriptTemplates(),
        },
      ).compiled,
    });
    const feature = createNoteFeature(harness.deps);
    const events: { itemKey: string; fields: string[] }[] = [];
    feature.on("frontmatter-eval-failed", (payload) => events.push(payload));

    await feature.updateNote(harness.file("Literature/Root.md"), {
      indexedKey: "ABC23456",
    });

    expect(harness.frontmatter()).toMatchObject({ title: "A Study" });
    expect(events).toEqual([]);
  });

  it("defers the content render and reports no update when the note has no managed region", async () => {
    const original = "# Just user content\n\nNo managed region here.";
    const harness = makeUpdateHarness({ content: original });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(original);
    expect(harness.renderContent).not.toHaveBeenCalled();
    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
  });

  it("leaves the note untouched when the markers are unbalanced (start only)", async () => {
    const original = `before\n${MARKER_START}\nOLD\nafter`;
    const harness = makeUpdateHarness({ content: original });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(original);
    expect(harness.renderContent).not.toHaveBeenCalled();
    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
  });

  it("leaves the note untouched when the markers are unbalanced (end only)", async () => {
    const original = `before\nOLD\n${MARKER_END}\nafter`;
    const harness = makeUpdateHarness({ content: original });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(original);
    expect(harness.renderContent).not.toHaveBeenCalled();
    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
  });

  it("replaces only the first of multiple managed regions and counts the rest", async () => {
    const region = formatManagedRegion("OLD");
    const harness = makeUpdateHarness({
      content: `${region}\nmid\n${region}\nend\n${region}`,
      renderedRegion: formatManagedRegion("NEW"),
    });

    const result = await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.content()).toBe(
      `${formatManagedRegion("NEW")}\nmid\n${region}\nend\n${region}`,
    );
    expect(harness.renderContent).toHaveBeenCalledOnce();
    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 2 });
  });

  it("preserves an unmanaged citekey field when the item has no citation key", async () => {
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_CITEKEY]: "stale2020" },
    });
    seedItem(
      harness.deps.db.client,
      makeItem({
        key: "ABC23456",
        indexedKey: "ABC23456",
        title: "A Study",
        citationKey: null,
      }),
    );

    await createNoteFeature(harness.deps).updateNote(
      harness.file("Literature/Root.md"),
      { indexedKey: "ABC23456" },
    );

    expect(harness.frontmatter()[FIELD_CITEKEY]).toBe("stale2020");
    expect(harness.frontmatter()[FIELD_ZOTERO_KEY]).toBe("ABC23456");
  });

  it("rejects without touching the file when the indexed key resolves to no item", async () => {
    const harness = makeUpdateHarness({ content: formatManagedRegion("OLD") });

    await expect(
      createNoteFeature(harness.deps).updateNote(
        harness.file("Literature/Root.md"),
        { indexedKey: "MSSNG234" },
      ),
    ).rejects.toThrow("Zotero item not found: MSSNG234");
    expect(harness.processMock).not.toHaveBeenCalled();
  });
});

const writeFixtures = new AsyncDisposableStack();
afterAll(() => writeFixtures.disposeAsync());
const writeFixture = openDbDeps(writeFixtures);
seedItem(
  writeFixture.db.client,
  makeItem({
    key: "ABC23456",
    indexedKey: "ABC23456",
    title: "A Study",
    citationKey: "smith2024",
  }),
);
const { reads } = await writeFixture.zoteroReads.ready;

describe("replacedKeys", () => {
  const books = "Bk3Qn7XvT2Lp" as ProfileId;
  function booksNote(
    entries: Parameters<typeof compileDocumentFrontmatter>[0],
    frontmatter: Record<string, unknown> = {
      [FIELD_LITERATURE_NOTE_PROFILE]: books,
    },
  ) {
    const harness = makeUpdateHarness({
      content: "",
      frontmatter,
      settings: {
        profiles: [{ id: books, label: "Books", document: "books.md" }],
      },
    });
    harness.deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter(entries),
      });
    return harness;
  }

  it("gives the keys the note's Profile replaces on each update, not those it keeps or appends", async () => {
    const harness = booksNote([
      { key: "status", merge: "replace", expr: "zt.title" },
      { key: "topics", merge: "append", value: ["a"] },
      { key: "rating", merge: "keep", value: 1 },
    ]);

    await expect(
      createNoteFeature(harness.deps).replacedKeys(harness.file("Root.md")),
    ).resolves.toEqual(new Set(["status"]));
  });

  it("gives the keys a Spread Entry with replace writes for the note's Item", async () => {
    const harness = booksNote([
      { merge: "replace", js: "({ shelf: zt.citationKey, venue: zt.title })" },
      { merge: "keep", js: "({ kept: 1 })" },
    ]);

    await expect(
      createNoteFeature(harness.deps).replacedKeys(harness.file("Root.md")),
    ).resolves.toEqual(new Set(["shelf", "venue"]));
  });

  it("gives the default Profile's own fields for a note with no stamp", async () => {
    const harness = makeUpdateHarness({
      content: "",
      frontmatterFields: [
        { key: "rating", merge: "replace", fn: () => 1 },
        { key: "tags", merge: "append", fn: () => [] },
      ],
    });

    await expect(
      createNoteFeature(harness.deps).replacedKeys(harness.file("Root.md")),
    ).resolves.toEqual(new Set(["rating"]));
  });

  it("reads the stamp of a note the metadata cache has not parsed yet once it does", async () => {
    const harness = booksNote([
      { key: "status", merge: "replace", expr: "zt.title" },
    ]);
    harness.host.metadataCache.hold();
    const file = harness.file("Root.md");
    const keys = createNoteFeature(harness.deps).replacedKeys(file);
    harness.host.metadataCache.settle();

    await expect(keys).resolves.toEqual(new Set(["status"]));
  });

  it("gives none where the note's Profile cannot be read", async () => {
    const harness = booksNote(
      [{ key: "status", merge: "replace", expr: "zt.title" }],
      { [FIELD_LITERATURE_NOTE_PROFILE]: "Gone (Zz9Zz9Zz9Zz9)" },
    );

    await expect(
      createNoteFeature(harness.deps).replacedKeys(harness.file("Root.md")),
    ).resolves.toEqual(new Set());
  });
});

describe("writeNoteUpdate", () => {
  const writeOptions = (scope?: UpdateScope): WriteNoteUpdateOptions => ({
    reads,
    item: makeItem({
      key: "ABC23456",
      indexedKey: "ABC23456",
      title: "A Study",
      citationKey: "smith2024",
    }),
    settings: {
      ...settingsDefaults,
      "note.default-profile": {
        ...settingsDefaults["note.default-profile"],
        bindings: {
          ...settingsDefaults["note.default-profile"].bindings,
          "note.literature-folder": "Literature",
        },
      },
    },
    scope,
    username: null,
  });

  it("replaces the region and preserves user content from the already-fetched item", async () => {
    const prefix = "user prefix\n\n";
    const suffix = "\n\nuser suffix";
    const harness = makeUpdateHarness({
      content: `${prefix}${formatManagedRegion("OLD")}${suffix}`,
      renderedRegion: formatManagedRegion("NEW"),
    });

    const result = await createNoteFeature(harness.deps).writeNoteUpdate(
      harness.file("Literature/Root.md"),
      writeOptions(),
    );

    expect(harness.content()).toBe(
      `${prefix}${formatManagedRegion("NEW")}${suffix}`,
    );
    expect(result).toEqual({ bodyUpdated: true, duplicateRegionCount: 0 });
  });

  it("leaves a caller's batch scope open for the rest of its run", async () => {
    const harness = makeUpdateHarness({ content: formatManagedRegion("OLD") });
    const outcomes = new ExcerptOutcomeScope();
    await using probe = excerptReuseProbe();
    const excerptScopes: (ExcerptOutcomeScope | undefined)[] = [];
    harness.deps.excerptImages = (options) => {
      excerptScopes.push(options.outcomes);
      let draft = true;
      return {
        annotationImageLink: () => null,
        hasDraft: () => draft,
        prepare: Effect.promise(async () => {
          await probe.resolve(options.outcomes);
          draft = false;
        }),
        summary: () => ({ zotero: 0, unchecked: 0, unavailable: 0 }),
      };
    };

    await createNoteFeature(harness.deps).writeNoteUpdate(
      harness.file("Literature/Root.md"),
      { ...writeOptions("full"), outcomes },
    );

    expect(excerptScopes).toEqual([outcomes]);
    await probe.resolve(outcomes);
    expect(probe.renders()).toBe(1);
  });

  it("leaves the note as it is when an image that the template prints cannot be prepared", async () => {
    const harness = makeUpdateHarness({ content: formatManagedRegion("OLD") });
    const failure = VaultError.make({
      operation: "cachedRead",
      path: "Literature/Root.md",
      message: "note unreadable",
      cause: null,
    });
    harness.deps.excerptImages = () => ({
      annotationImageLink: () => null,
      hasDraft: () => true,
      prepare: Effect.fail(failure),
      summary: () => ({ zotero: 0, unchecked: 0, unavailable: 0 }),
    });

    const exit = await createNoteFeature(harness.deps).writeNoteUpdateExit(
      harness.file("Literature/Root.md"),
      writeOptions("full"),
    );

    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(failure);
    expect(harness.content()).toBe(formatManagedRegion("OLD"));
  });

  it("honors scope 'metadata' by leaving the body untouched", async () => {
    const original = `prefix\n${formatManagedRegion("OLD")}\nsuffix`;
    const harness = makeUpdateHarness({ content: original });

    const result = await createNoteFeature(harness.deps).writeNoteUpdate(
      harness.file("Literature/Root.md"),
      writeOptions("metadata"),
    );

    expect(harness.content()).toBe(original);
    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
  });

  it("uses document Managed Frontmatter for a headless metadata update", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const original = `prefix\n${formatManagedRegion("OLD")}\nsuffix`;
    const harness = makeUpdateHarness({
      content: original,
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: profileId },
    });
    harness.deps.template.getLiteratureNoteTemplate = () =>
      makeDocumentTemplate({
        frontmatter: compileDocumentFrontmatter([
          { key: "title", merge: "replace", expr: "zt.title" },
        ]),
      });
    const options = writeOptions("metadata");
    const profileSettings: Settings = {
      ...options.settings,
      profiles: [{ id: profileId, label: "Books", document: "books.md" }],
    };
    harness.deps.profile = profileReader(
      profileSettings,
      harness.deps.app.metadataCache,
    );

    const result = await createNoteFeature(harness.deps).writeNoteUpdate(
      harness.file("Books/Root.md"),
      options,
    );

    expect(result).toEqual({ bodyUpdated: false, duplicateRegionCount: 0 });
    expect(harness.content()).toBe(original);
    expect(harness.processMock).toHaveBeenCalledOnce();
    expect(harness.frontmatter()).toMatchObject({
      title: "A Study",
      [FIELD_ZOTERO_KEY]: "ABC23456",
      [FIELD_LITERATURE_NOTE_PROFILE]: "Books (Bk3Qn7XvT2Lp)",
    });
  });

  it("refuses a conflicting explicit Profile on the headless batch seam", async () => {
    const stampedId = "Bk3Qn7XvT2Lp" as ProfileId;
    const requestedId = "Rz9Wm4YfH6Kd" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: stampedId },
    });
    const options = writeOptions();
    const profileSettings: Settings = {
      ...options.settings,
      profiles: [
        { id: stampedId, label: "Books" },
        { id: requestedId, label: "Papers" },
      ],
    };
    harness.deps.profile = profileReader(
      profileSettings,
      harness.deps.app.metadataCache,
    );
    options.profile = requestedId;

    const result = await createNoteFeature(harness.deps).writeNoteUpdate(
      harness.file("Books/Root.md"),
      options,
    );

    expect(result.diagnostic).toMatchObject({
      code: "literature-note-profile-conflict",
      existingProfile: stampedId,
      requestedProfile: requestedId,
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });

  it("refuses an unknown stamp on the headless batch seam instead of reporting a conflict", async () => {
    const requestedId = "Rz9Wm4YfH6Kd" as ProfileId;
    const harness = makeUpdateHarness({
      content: formatManagedRegion("OLD"),
      frontmatter: { [FIELD_LITERATURE_NOTE_PROFILE]: "legacy" },
    });
    const options = writeOptions();
    const profileSettings: Settings = {
      ...options.settings,
      profiles: [{ id: requestedId, label: "Papers" }],
    };
    harness.deps.profile = profileReader(
      profileSettings,
      harness.deps.app.metadataCache,
    );
    options.profile = requestedId;

    const result = await createNoteFeature(harness.deps).writeNoteUpdate(
      harness.file("Books/Root.md"),
      options,
    );

    expect(result.diagnostic).toMatchObject({
      code: "unknown-literature-note-profile",
      recovery: { action: "switch-profile" },
      stamp: "legacy",
    });
    expect(harness.processMock).not.toHaveBeenCalled();
  });
});

type RenderNoteData = {
  title: string | null;
  relatedItems: readonly {
    title: string | null;
    notePath: string;
    noteLink(alias?: string): string;
  }[];
  notePath: string;
  noteLink(alias?: string, subpath?: string): string;
};

function makeTemplate() {
  return {
    ready: Promise.resolve(),
    loaded: true,
    frontmatterFields: [],
    getLiteratureNoteTemplate: () => undefined,
    renderManagedContent: () => "",
    renderFilename<T extends object>(data: T): string {
      const { title, key } = data as { title: string | null; key: string };
      return title ?? key;
    },
    render<T extends object>(_name: string, data: T): string {
      const ctx = data as RenderNoteData;
      return [
        `root:${ctx.notePath}|${ctx.noteLink("Root alias")}`,
        ...ctx.relatedItems.map(
          (item) =>
            `${item.title}:${item.notePath}|${item.noteLink(item.title ?? undefined)}`,
        ),
      ].join("\n");
    },
  };
}

function makeDocumentTemplate(
  options: {
    createBody?: string;
    updateRegion?: string;
    filename?: string;
    hasManagedBlock?: boolean;
    frontmatter?: CompiledManagedFrontmatter;
  } = {},
): ResolvedLiteratureNoteTemplate & {
  renderForCreate: ReturnType<typeof vi.fn>;
  renderForUpdate: ReturnType<typeof vi.fn>;
  renderFilename: ReturnType<typeof vi.fn>;
} {
  const hasManagedBlock = options.hasManagedBlock ?? true;
  return {
    reference: "books.md",
    path: "templates/books.md",
    manifest: {
      id: "books",
      name: "Books",
      version: "1.0.0",
      author: "ZotLit",
      description: "Books fixture",
      contract: 1,
      filename: "{{ zt.title }}",
      language: "liquid",
      ...(options.frontmatter ? { frontmatter: [] } : {}),
    },
    frontmatter: options.frontmatter,
    hasManagedBlock,
    renderForCreate: vi.fn(() => options.createBody ?? "DOCUMENT BODY"),
    renderForUpdate: vi.fn(() =>
      hasManagedBlock
        ? (options.updateRegion ?? formatManagedRegion("DOCUMENT UPDATE"))
        : null,
    ),
    renderAnnotation: vi.fn(() => "DOCUMENT ANNOTATION"),
    renderFilename: vi.fn(() => options.filename ?? "Document note"),
  };
}

function compileDocumentFrontmatter(
  entries: Parameters<TemplateFacade["compileManagedFrontmatterEntries"]>[0],
  javascript = true,
): CompiledManagedFrontmatter {
  return new TemplateFacade(
    javascript ? { javascript: grantJavaScriptTemplates() } : {},
  ).compileManagedFrontmatterEntries(entries);
}

let caseFixtures = new AsyncDisposableStack();
afterEach(async () => {
  const opened = caseFixtures;
  caseFixtures = new AsyncDisposableStack();
  await opened.disposeAsync();
});

function openDbDeps(stack: AsyncDisposableStack) {
  const db = stack.adopt(makeDb(), ({ client }) => client.sqlite.close());
  const zoteroReads = stack.use(
    inProcessReadsService(sharedClientOpener(db.client)),
  );
  return { db, zoteroReads };
}

function makeDbDeps() {
  return openDbDeps(caseFixtures);
}

function makeDb(): TestDeps["db"] {
  const client = createClient(":memory:");
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(`
    ${seedWorksSql([])}
    insert into libraries (libraryID, type) values (2, 'group');
    insert into groups (groupID, libraryID, name) values (118, 2, 'Team');
  `);
  return { client };
}

function seedItem(client: NodeDatabaseClient, item: Item): void {
  const { fields } = item;
  const held = `select itemID from items where itemID = ${item.itemID} or (libraryID = ${item.libraryID} and key = '${item.key}')`;
  client.sqlite.exec(`
    delete from itemDataValues where valueID in (select valueID from itemData where itemID in (${held}));
    delete from itemData where itemID in (${held});
    delete from items where itemID in (${held});
    ${worksSql([
      {
        itemID: item.itemID,
        key: item.key,
        libraryID: item.libraryID,
        title: ("title" in fields ? fields.title : null) ?? undefined,
        citationKey:
          ("citationKey" in fields ? fields.citationKey : null) ?? undefined,
      },
    ])}
  `);
}

function forgetItem(client: NodeDatabaseClient, key: string): void {
  client.sqlite.exec(
    `delete from items where libraryID = 1 and key = '${key}';`,
  );
}

function seedRelatedItems(
  client: NodeDatabaseClient,
  itemID: number,
  related: readonly Item[],
): void {
  for (const item of related) seedItem(client, item);
  client.sqlite.exec(`
    insert or ignore into relationPredicates (predicateID, predicate)
      values (1, 'dc:relation');
    ${related
      .map(
        ({ key }) => `
          insert into itemRelations (itemID, predicateID, object)
            values (${itemID}, 1, 'http://zotero.org/users/local/AAAAAAAA/items/${key}');`,
      )
      .join("\n")}
  `);
}

function seedChildNotes(
  client: NodeDatabaseClient,
  parentItemID: number,
  keys: readonly string[],
): void {
  client.sqlite.exec(`
    insert into itemTypes (itemTypeID, typeName) values (98, 'note');
    ${keys
      .map(
        (key, index) => `
          insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
            values (${50 + index}, 98, '2024-01-15 10:00:00', '2024-01-15 10:00:00', 1, '${key}');
          insert into itemNotes (itemID, parentItemID, note, title)
            values (${50 + index}, ${parentItemID}, '<p>Note</p>', null);`,
      )
      .join("\n")}
  `);
}

function makeSettings(
  overrides: Partial<Settings> &
    Partial<ResolvedLiteratureNoteProfileBindings> = {},
): TestDeps["settings"] {
  const {
    ["note.literature-folder"]: literatureFolder,
    ["citation.references-style"]: referencesStyle,
    ["note.import-folder"]: importFolder,
    ["note.import-colored-highlights"]: importColoredHighlights,
    ["note.import-annotations-as-template"]: importAnnotationsAsTemplate,
    ...persisted
  } = overrides;
  const current = {
    ...settingsDefaults,
    ...persisted,
    "note.default-profile": {
      ...settingsDefaults["note.default-profile"],
      ...persisted["note.default-profile"],
      bindings: {
        ...settingsDefaults["note.default-profile"].bindings,
        ...persisted["note.default-profile"]?.bindings,
        "note.literature-folder": literatureFolder ?? "Literature",
        ...(referencesStyle === undefined
          ? {}
          : { "citation.references-style": referencesStyle }),
        ...(importFolder === undefined
          ? {}
          : { "note.import-folder": importFolder }),
        ...(importColoredHighlights === undefined
          ? {}
          : { "note.import-colored-highlights": importColoredHighlights }),
        ...(importAnnotationsAsTemplate === undefined
          ? {}
          : {
              "note.import-annotations-as-template":
                importAnnotationsAsTemplate,
            }),
      },
    },
  };
  return {
    current: Effect.succeed(current),
    update: (patch) =>
      Effect.sync(() => {
        Object.assign(
          current,
          typeof patch === "function" ? patch(current) : patch,
        );
        return current;
      }),
  };
}

function seedRememberedProfile(
  settings: TestDeps["settings"],
  selector: ProfileId,
): void {
  Object.assign(Effect.runSync(settings.current), {
    "note.last-used-profile": selector,
  });
}

function makeApp(files: Record<string, string> = {}) {
  const host = createObsidianHost(files);
  const vault = Object.assign(host.vault, {
    create: vi.fn(host.vault.create.bind(host.vault)),
  });
  const links: {
    path: string;
    sourcePath: string;
    alias: string | undefined;
  }[] = [];

  return {
    ...host.app,
    host,
    vault,
    fileManager: Object.assign(new MemoryFileManager(), {
      links,
      // oxlint-disable-next-line max-params -- the fake keeps the signature of Obsidian's FileManager.generateMarkdownLink
      generateMarkdownLink(
        file: TFile,
        sourcePath: string,
        subpath?: string,
        alias?: string,
      ): string {
        links.push({ path: file.path, sourcePath, alias });
        return alias ? `[[${file.path}|${alias}]]` : `[[${file.path}]]`;
      },
      renameFile: vi.fn(),
    }),
  };
}

async function createSelfLinkedNote(
  format: LinkFormat,
  others: readonly string[],
  {
    filename = "Root",
    profileFilename,
  }: { filename?: string; profileFilename?: string } = {},
) {
  const app = makeApp(Object.fromEntries(others.map((path) => [path, ""])));
  app.vault.newLinkFormat = format;
  const { generateMarkdownLink, getFirstLinkpathDest } = obsidianLinks(
    app.vault,
  );
  Object.assign(app.fileManager, { generateMarkdownLink });
  Object.assign(app.metadataCache, { getFirstLinkpathDest });
  const linksTo = (link: (alias?: string, subpath?: string) => string) =>
    [link(), link("Me"), link(undefined, "#Notes")].join(" ");
  const render = (data: object) => {
    const note = data as RenderNoteData;
    return `${linksTo((alias, subpath) => note.noteLink(alias, subpath))} at ${note.notePath}`;
  };
  const document = makeDocumentTemplate({ filename: profileFilename });
  document.renderForCreate.mockImplementation(render);
  const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
  const item = makeItem({
    key: "RTKEY234",
    indexedKey: "RTKEY234",
    title: "Root",
    citationKey: null,
  });
  const file = createdFile(
    await createNoteFeature({
      app,
      template: {
        ...makeTemplate(),
        renderFilename: () => filename,
        getLiteratureNoteTemplate: () =>
          profileFilename ? document : undefined,
        render: (_name: string, data: object) => render(data),
      },
      ...makeDbDeps(),
      noteIndex: {
        getImportedNoteByNoteKey: () => [],
        whenIndexed: async () => {},
        getNotesByItemKey: () => [],
      },
      zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
      settings: makeSettings({
        profiles: [{ id: profileId, label: "Books", document: "books.md" }],
      }),
      attachmentImport: blockedAttachmentImport,
    }).createNote(item, profileFilename ? { profile: profileId } : {}),
  );
  return {
    file,
    body: app.vault.contents.get(file.path),
    later: linksTo((alias, subpath) =>
      generateMarkdownLink(file, file.path, subpath, alias),
    ),
  };
}

function makeFile(path: string): TFile {
  const file = new TFile();
  file.path = path;
  file.name = path.split("/").at(-1) ?? path;
  file.basename = file.name.replace(/\.md$/, "");
  file.extension = "md";
  return file;
}

function createdFile(
  result: Awaited<ReturnType<NoteFeatureHandle["createNote"]>>,
): TFile {
  expect(result.outcome).toBe("created");
  if (result.outcome !== "created") {
    throw new Error(`Expected a created note, got ${result.outcome}`);
  }
  return result.file;
}

function makeItem(
  input: Partial<BaseItem> & {
    key: string;
    indexedKey: string;
    title: string;
    citationKey: string | null;
  },
): Item {
  const fields = {
    itemType: "journalArticle",
    title: input.title,
    citationKey: input.citationKey,
  } as ItemFields;
  const baseFields = itemBaseFields(fields);
  return {
    itemID: input.itemID ?? 1,
    libraryID: input.libraryID ?? 1,
    key: input.key,
    indexedKey: input.indexedKey,
    dateAdded: rowInstant("2024-01-15T10:00:00Z"),
    dateModified: rowInstant("2024-01-15T10:00:00Z"),
    creators: [],
    primaryCreatorType: "author",
    customFields: new Map(),
    groupID: null,
    fields,
    baseFields,
    venue: resolveVenue(baseFields),
  };
}

function makeCreateGateItem(): Item {
  return {
    itemID: 1,
    libraryID: 1,
    key: "RTKEY234",
    indexedKey: "RTKEY234",
    dateAdded: rowInstant("2024-01-15T10:00:00Z"),
    dateModified: rowInstant("2024-01-15T10:00:00Z"),
    creators: [],
    primaryCreatorType: "author",
    customFields: new Map(),
    groupID: null,
    fields: {
      itemType: "journalArticle",
      title: "Root",
      citationKey: "root",
    },
    baseFields: {
      publicationTitle: null,
      publisher: null,
      volume: null,
      issue: null,
      pages: null,
    },
    venue: null,
  };
}
