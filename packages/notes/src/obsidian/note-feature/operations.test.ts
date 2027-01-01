import type { NoteFeatureSources } from "#__fixtures__/note-feature/note-feature.ts";
import type { PlanningSources } from "#__fixtures__/note-feature/planning-context.ts";
import type { ProfileFixtureSettings as Settings } from "#__fixtures__/profile/reader.ts";
import type { NoteCitations } from "#desktop/note-feature/citations-handle.ts";
import type { NoteFeatureHandle } from "#desktop/note-feature/handle.ts";
import type { ResolvedLiteratureNoteProfileBindings } from "#obsidian/profile/bindings.ts";
import type { ResolvedLiteratureNoteTemplate } from "#obsidian/template/service.ts";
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

import { availableOutcome } from "@zotlit/annotations/__fixtures__/excerpt-image/outcome.ts";
import {
  redPng,
  bluePng,
} from "@zotlit/annotations/__fixtures__/excerpt-image/png.ts";
import { noExcerpts } from "@zotlit/annotations/__fixtures__/excerpt-image/preparation.ts";
import { excerptReuseProbe } from "@zotlit/annotations/__fixtures__/excerpt-image/reuse.ts";
import { chromiumLosslessWebp } from "@zotlit/annotations/__fixtures__/excerpt-image/webp.ts";
import {
  imageNameOfZotLit22,
  SEED_SERVER_ID,
} from "@zotlit/annotations/__fixtures__/excerpt-image/zotlit-2-2.ts";
import {
  PNG_FORMAT,
  WEBP_FORMAT,
} from "@zotlit/annotations/core/excerpt-image/format.ts";
import { ExcerptOutcomeScope } from "@zotlit/annotations/obsidian/excerpt-image/outcome-scope.ts";
import type {
  ExcerptOutcome,
  ExcerptRequest,
} from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { resolveVenue } from "@zotlit/db";
import type { Item } from "@zotlit/db";
import { createFixtureSchema, rowInstant } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import type { BaseItem } from "@zotlit/db/__fixtures__/internals";
import type { NodeDatabaseClient } from "@zotlit/db/client/node";
import { itemBaseFields } from "@zotlit/db/item-fixture";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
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
import { ZoteroFilesRefused } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import type { ZoteroFileProblem } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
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
        const prepareImages = vi.fn<NonNullable<TestDeps["excerptImages"]>>(
          () => noExcerpts(),
        );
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
          indexedKey: "ABC23456",
          filename: {},
        });
        expect(preview.path).not.toBe("Reading/Paper.md");
        expect(preview.properties).toEqual({
          "zotero-key": "ABC23456",
          "zotlit-profile": "Reading (Bk3Qn7XvT2Lp)",
          topic: "Research",
        });
        expect(preview.body).toBe("# A Study");
        expect(
          prepareImages.mock.calls.map(([{ preview }]) => preview),
        ).toEqual([true]);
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
        indexedKey: "ABC23456",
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

const EMBED_IMAGES =
  "<% for (const a of zt.annotations) { %><%= embed(a.imgLink) %>\n<% } %>";
const PAPER_PDF = "/zotero/storage/RGRPDF24/paper.pdf";

describe("createNote", () => {
  interface ExcerptNote {
    template?: string;
    zoteroFiles?: readonly string[];
    settings?: Partial<Settings>;
    resolve?: (request: ExcerptRequest) => ExcerptOutcome;
  }

  const drawn = (bytes: Uint8Array<ArrayBuffer>) =>
    availableOutcome({
      bytes,
      format: PNG_FORMAT,
      provenance: "rendered",
      freshness: "checked",
    });

  async function openExcerptNote(
    cleanup: AsyncDisposableStack,
    {
      template = `${EMBED_IMAGES}End of note`,
      zoteroFiles = [PAPER_PDF],
      settings,
      resolve = () => drawn(redPng),
    }: ExcerptNote = {},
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
        "attachment.zotero-images": "copy",
        "attachment.folder-path": "Images",
        ...settings,
      },
    });
    deps.zoteroFiles = zoteroFiles;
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
    const resolver = {
      resolve: vi.fn(
        async (request: ExcerptRequest): Promise<ExcerptOutcome> => {
          expect(state.leaseReleased).toBe(false);
          return resolve(request);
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
    engine.define("note", template);
    const render = <T extends object>(name: string, data: T) =>
      engine.render(name, data);
    deps.template = {
      ...makeTemplate(),
      render,
      renderManagedContent: (data) => render("content", data),
    };
    const feature = createNoteFeature(deps);
    const paper = makeItem({
      key: "RTKEY234",
      indexedKey: "RTKEY234",
      title: "Paper",
      citationKey: "paper2026",
    });
    seedItem(client, paper);
    const create = () => feature.createNote(paper);
    return { root, deps, app, engine, resolver, state, feature, create };
  }

  async function openWrittenNote(cleanup: AsyncDisposableStack) {
    const note = await openExcerptNote(cleanup);
    const { root, app, engine, resolver, state, feature } = note;
    await note.create();
    const file = app.host.file("Literature/Paper.md");
    const markdown = await readFile(`${root}/${file.path}`, "utf8");
    const original = `---\nzotero-key: RTKEY234\n---\nUser introduction\n${formatManagedRegion(markdown)}\nUser conclusion`;
    app.vault.modifyFile(file.path, original);
    Object.assign(app.metadataCache, {
      getFirstLinkpathDest: (path: string) => makeFile(path),
    });
    engine.define("content", EMBED_IMAGES);
    resolver.resolve.mockClear();
    state.leaseReleased = false;
    return {
      ...note,
      file,
      original,
      images: await readdir(`${root}/Images`),
      text: () => app.host.text(file.path)!,
      updatePdf: () =>
        note.deps.db.client.sqlite.exec(
          `update itemAttachments set storageHash = '${"2".repeat(32)}', storageModTime = 1700000000000 where itemID = 90`,
        ),
      write: (kind: "refresh" | "overwrite") =>
        kind === "overwrite"
          ? feature.overwriteNote(file, "RTKEY234")
          : feature.updateNote(file, { indexedKey: "RTKEY234" }),
    };
  }

  const imagesIn = async (root: string) => {
    const names = await readdir(`${root}/Images`).catch(() => []);
    return Promise.all(names.map((name) => readFile(`${root}/Images/${name}`)));
  };

  const refusal = (key: string, reason: ZoteroFileProblem["reason"]) => ({
    subject: { kind: "annotation", key, pageLabel: "1" },
    problem: { reason },
  });
  const bothRefused = (reason: ZoteroFileProblem["reason"]) => [
    refusal("FDRFQ7C2", reason),
    refusal("TYY6Z6ZF", reason),
  ];
  const refusedWith = async (write: Promise<unknown>) => {
    const error = await write.then(
      () => cannotFail("The write is refused", "it wrote the note"),
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(ZoteroFilesRefused);
    return (error as ZoteroFilesRefused).refusals;
  };

  it.each([
    [
      "both images",
      {},
      { images: [redPng, redPng], asked: ["FDRFQ7C2", "TYY6Z6ZF"] },
    ],
    [
      "one image",
      { template: `${INK_IMAGES}End of note` },
      { images: [redPng], asked: ["TYY6Z6ZF"] },
    ],
    ["no image", { template: "End of note" }, { images: [], asked: [] }],
    [
      "no image that Zotero has not downloaded",
      { template: "End of note", zoteroFiles: [] },
      { images: [], asked: [] },
    ],
  ] satisfies [
    string,
    ExcerptNote,
    { images: Uint8Array[]; asked: string[] },
  ][])(
    "gives a new note the images that its template prints, and draws no other (%s)",
    async (_prints, note, { images, asked }) => {
      await using cleanup = new AsyncDisposableStack();
      const { root, resolver, state, create } = await openExcerptNote(
        cleanup,
        note,
      );
      const result = await create();

      expect(result.outcome).toBe("created");
      expect(state.leaseReleased).toBe(true);
      const markdown = await readFile(`${root}/Literature/Paper.md`, "utf8");
      expect(markdown).toContain("End of note");
      expect(markdown.split("![[Images/zotlit-excerpt-")).toHaveLength(
        images.length + 1,
      );
      expect(await imagesIn(root)).toEqual(images);
      expect(
        resolver.resolve.mock.calls.map(([request]) => ({
          key: request.annotation.key,
          parent: request.attachmentKey,
          source: request.source.kind,
          pdf: request.pdfPath,
        })),
      ).toEqual(
        asked.map((key) => ({
          key,
          parent: "RGRPDF24",
          source: "zotero-db",
          pdf: PAPER_PDF,
        })),
      );
    },
  );

  it.each([
    {
      when: "the PDF is not on the disk",
      note: { zoteroFiles: [] },
      refusals: bothRefused("missing"),
    },
    {
      when: "ZotLit Reader is not available",
      note: {
        resolve: () => ({
          kind: "unavailable",
          reader: { status: "absent" },
        }),
      },
      refusals: bothRefused("reader-unavailable"),
    },
    {
      when: "one image cannot be drawn",
      note: {
        resolve: ({ annotation }) => {
          if (annotation.type === "image")
            throw new Error("Image renderer failed");
          return drawn(redPng);
        },
      },
      refusals: [refusal("FDRFQ7C2", "not-drawn")],
    },
    {
      when: "Zotero has no image to link",
      note: { settings: { "attachment.zotero-images": "link" } },
      refusals: bothRefused("no-zotero-image"),
    },
  ] satisfies {
    when: string;
    note: ExcerptNote;
    refusals: ReturnType<typeof refusal>[];
  }[])("creates no note when $when", async ({ note, refusals }) => {
    await using cleanup = new AsyncDisposableStack();
    const { app, create } = await openExcerptNote(cleanup, note);
    expect(await refusedWith(create())).toEqual(refusals);
    expect(app.vault.create).not.toHaveBeenCalled();
  });

  it.each(["refresh", "overwrite"] as const)(
    "replaces the linked excerpts with fresh ones (%s)",
    async (kind) => {
      await using cleanup = new AsyncDisposableStack();
      const note = await openWrittenNote(cleanup);
      note.updatePdf();
      note.resolver.resolve.mockImplementation(async () => drawn(bluePng));
      await note.write(kind);
      expect(note.text().split("![[Images/zotlit-excerpt-")).toHaveLength(3);
      for (const name of note.images) {
        expect(note.text()).not.toContain(name);
        expect(await readFile(`${note.root}/Images/${name}`)).toEqual(redPng);
      }
      expect(await readdir(`${note.root}/Images`)).toHaveLength(4);
    },
  );

  async function openNoteOfZotLit22(cleanup: AsyncDisposableStack) {
    const note = await openExcerptNote(cleanup);
    const { root, deps, app, engine } = note;
    deps.db.client.sqlite.exec(SEED_SERVER_ID);
    engine.define("content", EMBED_IMAGES);
    const name = imageNameOfZotLit22({
      dataDir: "/zotero",
      attachmentKey: "RGRPDF24",
      annotationKey: "FDRFQ7C2",
    });
    const old = `Images/${name}`;
    await mkdir(`${root}/Images`, { recursive: true });
    await writeFile(`${root}/${old}`, redPng);
    app.vault.addFile(old, "");
    const file = app.vault.createFile(
      "Literature/Paper.md",
      `---\nzotero-key: RTKEY234\n---\n![[${old}|300]]\n${formatManagedRegion(`![[${old}]]`)}`,
    );
    const other = app.vault.createFile("Other.md", `![[${old}]]`);
    for (const { path } of [file, other])
      app.metadataCache.resolvedLinks[path] = { [old]: 1 };
    return {
      ...note,
      old,
      file,
      texts: () => [file, other].map(({ path }) => app.host.text(path)!),
      trashed: () => app.fileManager.trashed.map(({ path }) => path),
    };
  }

  it("leaves an image of ZotLit 2.2 and the notes that link it when the write is refused for another file", async () => {
    await using cleanup = new AsyncDisposableStack();
    const note = await openNoteOfZotLit22(cleanup);
    note.deps.db.client.sqlite.exec(`
      insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key) values
        (93, ${ATTACHMENT_TYPE_ID}, '2025-01-01 00:00:00', '2025-01-01 00:00:00', 1, 'LNKD2345');
      insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path) values
        (93, 1, 2, 'application/pdf', 'attachments:linked.pdf');
    `);
    const template = `${EMBED_IMAGES}<% for (const a of zt.attachments) { %><%= a.fileLink() %><% } %>`;
    for (const name of ["content", "note"]) note.engine.define(name, template);
    const before = note.texts();

    for (const write of [
      () => note.feature.updateNote(note.file, { indexedKey: "RTKEY234" }),
      () => note.feature.overwriteNote(note.file, "RTKEY234"),
    ]) {
      note.state.leaseReleased = false;
      expect(await refusedWith(write())).toMatchObject([
        { subject: { key: "LNKD2345" } },
      ]);
      expect(note.texts()).toEqual(before);
      expect(note.trashed()).toEqual([]);
    }
  });

  it("puts the new image in the place of the one of ZotLit 2.2 after it writes the note", async () => {
    await using cleanup = new AsyncDisposableStack();
    const note = await openNoteOfZotLit22(cleanup);

    await note.feature.updateNote(note.file, { indexedKey: "RTKEY234" });

    const [written, other] = note.texts();
    const [link] = other!.match(/Images\/[^\]]+/)!;
    expect(link).not.toBe(note.old);
    expect(written).not.toContain(note.old);
    expect(written).toContain(`![[${link}|300]]`);
    expect(written).toContain(`![[${link}]]`);
    expect(note.trashed()).toEqual([note.old]);
  });

  it.each([
    [
      "ZotLit Reader draws nothing",
      "not-drawn",
      ({ resolver }) =>
        resolver.resolve.mockResolvedValue({ kind: "unavailable" }),
    ],
    [
      "the drawing fails",
      "not-drawn",
      ({ resolver }) =>
        resolver.resolve.mockRejectedValue(new Error("Resolver failed")),
    ],
    [
      "the vault takes no new file",
      "not-saved",
      ({ resolver, app, root, images }) => {
        resolver.resolve.mockResolvedValue(drawn(bluePng));
        Object.assign(hostAppParts(app).vault.adapter, {
          getFullPath: (path: string) => {
            if (
              path.endsWith(".png") &&
              !images.some((name) => path.endsWith(name))
            )
              throw new Error("Destination write failed");
            return `${root}/${path}`;
          },
        });
      },
    ],
  ] satisfies [
    string,
    ZoteroFileProblem["reason"],
    (note: Awaited<ReturnType<typeof openWrittenNote>>) => void,
  ][])(
    "keeps the linked excerpts when a refresh cannot replace them (%s)",
    async (_when, reason, fail) => {
      await using cleanup = new AsyncDisposableStack();
      const note = await openWrittenNote(cleanup);
      note.updatePdf();
      fail(note);
      for (const kind of ["refresh", "overwrite"] as const) {
        note.state.leaseReleased = false;
        expect(await refusedWith(note.write(kind))).toEqual(
          bothRefused(reason),
        );
        expect(note.text()).toBe(note.original);
      }
      expect(await imagesIn(note.root)).toEqual([redPng, redPng]);
    },
  );

  it.each([
    ["no image", "Text only", []],
    ["one image", INK_IMAGES, ["TYY6Z6ZF"]],
  ] as const)(
    "draws only the images that its template prints when it rewrites a note (%s)",
    async (_prints, content, asked) => {
      await using cleanup = new AsyncDisposableStack();
      const note = await openWrittenNote(cleanup);
      note.updatePdf();
      note.engine.define("content", content);
      note.engine.define("note", content);
      await note.write("refresh");
      expect(
        note.resolver.resolve.mock.calls.map(
          ([request]) => request.annotation.key,
        ),
      ).toEqual(asked);
      note.resolver.resolve.mockClear();
      note.state.leaseReleased = false;
      await note.write("overwrite");
      expect(note.resolver.resolve).not.toHaveBeenCalled();
      expect(note.text()).not.toContain("User introduction");
    },
  );

  it("keeps the order of a template that reverses the annotations in place and prints their images", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { app, create, engine, feature, state } = await openExcerptNote(
      cleanup,
      { template: REVERSED_IMAGES },
    );
    engine.define("content", REVERSED_IMAGES);
    await create();
    const file = app.host.file("Literature/Paper.md");
    const keys = () => app.host.text(file.path)!.match(/^[A-Z0-9]{8}(?= !)/gm);
    const created = keys();
    app.vault.modifyFile(
      file.path,
      `---\nzotero-key: RTKEY234\n---\n${formatManagedRegion("Old")}`,
    );
    state.leaseReleased = false;
    await feature.updateNote(file, { indexedKey: "RTKEY234" });
    const updated = keys();
    state.leaseReleased = false;
    await feature.overwriteNote(file, "RTKEY234");
    const overwritten = keys();

    const reversed = ["TYY6Z6ZF", "FDRFQ7C2"];
    expect({ created, updated, overwritten }).toEqual({
      created: reversed,
      updated: reversed,
      overwritten: reversed,
    });
  });

  it("gives each render the whole path of a collection when the template shortens it in place", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { app, deps, engine, feature } = await openExcerptNote(cleanup);
    deps.db.client.sqlite.exec(`
      insert into collections (collectionID, collectionName, libraryID, key) values (1, 'Reading', 1, 'CLCTN234');
      insert into collectionItems (collectionID, itemID) values (1, 1);
    `);
    engine.define(
      "content",
      `<%= zt.collections.map((c) => c.path.pop()).join() %>\n${INK_IMAGES}`,
    );
    const file = app.vault.createFile(
      "Literature/Paper.md",
      `---\nzotero-key: RTKEY234\n---\n${formatManagedRegion("Old")}`,
    );

    await feature.updateNote(file, { indexedKey: "RTKEY234" });

    expect(app.host.text(file.path)).toMatch(/^Reading\n!\[\[Images\//m);
  });

  it("gives a property of a Profile document the link of its image when it updates a note", async () => {
    await using cleanup = new AsyncDisposableStack();
    const { app, deps, feature, root } = await openExcerptNote(cleanup);
    const id = "Bk3Qn7XvT2Lp" as ProfileId;
    deps.settings = makeSettings({
      "attachment.zotero-images": "copy",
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
    const file = app.vault.createFile(
      "Literature/Paper.md",
      `---\nzotero-key: RTKEY234\nzotlit-profile: ${id}\n---\n`,
    );

    await feature.updateNote(file, { indexedKey: "RTKEY234" });

    const [image] = await readdir(`${root}/Images`);
    expect(parseFrontMatter(app.host.text(file.path)!).cover).toBe(
      `[[Images/${image}]]`,
    );
  });

  describe("the preview of a new note", () => {
    const openPreview = Effect.fnUntraced(function* (note: ExcerptNote) {
      const cleanup = yield* Effect.acquireDisposable(
        Effect.sync(() => new AsyncDisposableStack()),
      );
      const id = "Bk3Qn7XvT2Lp" as ProfileId;
      const profiles = [{ id, label: "Reading", document: "reading.md" }];
      const opened = yield* Effect.promise(() =>
        openExcerptNote(cleanup, {
          ...note,
          settings: { ...note.settings, profiles },
        }),
      );
      const { deps, engine, feature } = opened;
      const document = makeDocumentTemplate({ filename: "Paper" });
      document.renderForCreate.mockImplementation((data: object) =>
        engine.render("note", data),
      );
      deps.template.getLiteratureNoteTemplate = () => document;
      const preview = yield* feature.service.prepareProfileNote({
        profile: profileReader(
          deps.bridge!.runSync(deps.settings.current),
        ).resolveProfile(id)!,
        document,
        indexedKey: "RTKEY234",
        filename: {},
      });
      opened.state.leaseReleased = false;
      return { ...opened, preview };
    });

    it.effect.each([
      {
        images: "copy",
        zoteroFiles: [PAPER_PDF],
        link: "![[Images/zotlit-excerpt-",
      },
      {
        images: "link",
        zoteroFiles: [
          "/zotero/cache/library/FDRFQ7C2.png",
          "/zotero/cache/library/TYY6Z6ZF.png",
        ],
        link: "file:///zotero/cache/library/",
      },
    ] as const)(
      "is the text of the note that the write gives (images: $images)",
      ({ images, zoteroFiles, link }) =>
        Effect.gen(function* () {
          const { root, app, resolver, preview } = yield* openPreview({
            settings: { "attachment.zotero-images": images },
            zoteroFiles,
            resolve: () =>
              availableOutcome({
                bytes: chromiumLosslessWebp,
                format: WEBP_FORMAT,
                provenance: "rendered",
                freshness: "checked",
              }),
          });
          expect(preview.refused).toBeUndefined();
          expect(preview.body.split(link)).toHaveLength(3);
          expect(resolver.resolve).not.toHaveBeenCalled();
          const saved = yield* Effect.promise(() => imagesIn(root));
          expect(saved).toEqual([]);

          const created = yield* preview.create;
          expect(app.host.text(createdFile(created).path)).toContain(
            preview.body,
          );
        }),
    );

    it.effect("tells why the write is refused", () =>
      Effect.gen(function* () {
        const { app, preview } = yield* openPreview({ zoteroFiles: [] });
        expect(preview.refused?.refusals).toEqual(bothRefused("missing"));
        const error = yield* Effect.flip(preview.create);
        expect(error).toMatchObject({
          _tag: "ZoteroFilesRefused",
          refusals: bothRefused("missing"),
        });
        expect(app.vault.create).not.toHaveBeenCalled();
      }),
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

  it.effect(
    "names the note of a related item as its Profile does, in the preview, the new note and an update",
    () =>
      Effect.gen(function* () {
        const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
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
        const document = makeDocumentTemplate();
        document.renderFilename.mockImplementation(
          (item: { title: string }) => `books-${item.title}`,
        );
        const relatedPaths = (note: RenderNoteData) =>
          formatManagedRegion(
            note.relatedItems.map(({ notePath }) => notePath).join(),
          );
        document.renderForCreate.mockImplementation(relatedPaths);
        document.renderForUpdate.mockImplementation(relatedPaths);
        const app = makeApp();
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
                bindings: { "note.literature-folder": "Reading" },
              },
            ],
          }),
        };
        seedItem(deps.db.client, root);
        seedRelatedItems(deps.db.client, root.itemID, [related]);
        const feature = createNoteFeature(deps);

        const create = (item: Item) =>
          Effect.promise(async () =>
            createdFile(await feature.createNote(item, { profile: profileId })),
          );

        const settings = yield* deps.settings.current;
        const preview = yield* feature.service.prepareProfileNote({
          profile: profileReader(settings).resolveProfile(profileId)!,
          document,
          indexedKey: root.indexedKey,
          filename: { title: "Root" },
        });
        const first = yield* create(root);
        const created = app.vault.contents.get(first.path)!;
        app.vault.contents.set(
          first.path,
          created.replace("books-Related", "Old name"),
        );
        yield* Effect.promise(() =>
          feature.updateNote(first, { indexedKey: root.indexedKey }),
        );
        const updated = app.vault.contents.get(first.path)!;
        const second = yield* create(related);

        expect(second.path).toBe("Reading/books-Related.md");
        expect(preview.body).toContain(second.path);
        expect(created).toContain(second.path);
        expect(updated).toContain(second.path);
      }),
  );

  it("gives no path to a related item whose note would take the path of the new note", async () => {
    const profileId = "Bk3Qn7XvT2Lp" as ProfileId;
    const edition = (itemID: number, key: string) =>
      makeItem({
        itemID,
        key,
        indexedKey: key,
        title: "Paper",
        citationKey: key.toLowerCase(),
      });
    const first = edition(1, "RTKEY234");
    const document = makeDocumentTemplate();
    document.renderFilename.mockImplementation(
      (item: { title: string }) => `${item.title}${filenameSuffix()}`,
    );
    document.renderForCreate.mockImplementation((note: RenderNoteData) =>
      note.relatedItems
        .map(({ notePath }) => `Related:${notePath ?? "none"}`)
        .join(),
    );
    const app = makeApp();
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
            bindings: { "note.literature-folder": "Reading" },
          },
        ],
      }),
    };
    seedRelatedItems(deps.db.client, first.itemID, [edition(2, "RELFALL2")]);

    const file = createdFile(
      await createNoteFeature(deps).createNote(first, { profile: profileId }),
    );

    expect(file.path).toBe("Reading/Paper.md");
    expect(app.vault.contents.get(file.path)).toContain("Related:none");
  });

  it.each([
    "Literature/Related.md",
    "literature/Related.md",
    "Literature/related.md",
  ])(
    "gives no link to a related item without a note where %s is another note",
    async (occupied) => {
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
      const app = makeApp({ [occupied]: "Mine" });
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
        settings: makeSettings(),
      };
      seedRelatedItems(deps.db.client, root.itemID, [related]);

      const file = createdFile(await createNoteFeature(deps).createNote(root));

      expect(app.vault.contents.get(file.path)).toContain("Related:null|null");
    },
  );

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

  it("previews the link of a new note to itself as the write gives it", async () => {
    const { body, preview } = await createSelfLinkedNote(
      "shortest",
      ["literature/Other.md"],
      { profileFilename: "Book Root" },
    );

    expect(preview).toBe(
      "[[Book Root]] [[Book Root|Me]] [[#Notes]] at literature/Book Root.md",
    );
    expect(body).toContain(preview);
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
    });

    const first = await feature.createNote(item);
    app.vault.modifyFile(createdFile(first).path, "Body");
    app.metadataCache.settle();
    const second = await feature.createNote(item);

    expect(first.outcome).toBe("created");
    expect(second.outcome).toBe("created");
    expect(app.vault.create).toHaveBeenCalledTimes(2);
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
    const prepare = vi.fn<NonNullable<TestDeps["excerptImages"]>>(() =>
      noExcerpts(),
    );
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
    {
      name: "a note with its subfolders when the vault holds its Profile's folder in another letter case",
      stamp: undefined,
      path: "literature/2024/smith2024.md",
      expected: "books/2024/smith2024.md",
    },
    {
      name: "an Imported Note with its subfolders when the vault holds the Imported note folder in another letter case",
      stamp: "Bk3Qn7XvT2Lp",
      noteKey: "NTE23456",
      path: "imported/2024/Child.md",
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
        ...noExcerpts(),
        hasDraft: () => draft,
        prepare: Effect.promise(async () => {
          await probe.resolve(options.outcomes);
          draft = false;
        }),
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
      ...noExcerpts(),
      hasDraft: () => true,
      prepare: Effect.fail(failure),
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
  const settings = makeSettings({
    profiles: [{ id: profileId, label: "Books", document: "books.md" }],
  });
  const db = makeDbDeps();
  const feature = createNoteFeature({
    app,
    template: {
      ...makeTemplate(),
      renderFilename: () => filename,
      getLiteratureNoteTemplate: () => (profileFilename ? document : undefined),
      render: (_name: string, data: object) => render(data),
    },
    ...db,
    noteIndex: {
      getImportedNoteByNoteKey: () => [],
      whenIndexed: async () => {},
      getNotesByItemKey: () => [],
    },
    zoteroPref: { dataDir: "/zotero", baseAttachmentPath: null },
    settings,
  });
  seedItem(db.db.client, item);
  const preview = profileFilename
    ? await Effect.runPromise(
        feature.service.prepareProfileNote({
          profile: profileReader(
            Effect.runSync(settings.current),
          ).resolveProfile(profileId)!,
          document,
          indexedKey: item.indexedKey,
          filename: {},
        }),
      )
    : undefined;
  const file = createdFile(
    await feature.createNote(
      item,
      profileFilename ? { profile: profileId } : {},
    ),
  );
  return {
    file,
    preview: preview?.body,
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
