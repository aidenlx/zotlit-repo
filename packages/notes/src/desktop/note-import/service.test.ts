import type { ProfileFixtureSettings as Settings } from "#__fixtures__/profile/reader.ts";
import type { ChildNoteLinkDeps } from "#obsidian/note-import/child-note-link.ts";
import type { ResolvedLiteratureNoteProfileBindings } from "#obsidian/profile/bindings.ts";
import type { TemplateOperations } from "#obsidian/template/service.ts";
import { it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import type { TFile } from "obsidian";
import { stringifyYaml } from "obsidian";
import { afterAll, beforeEach, describe, expect, vi } from "vitest";

import { USER_LIBRARY_ID } from "@zotlit/db";
import { rowInstant } from "@zotlit/db-testing";
import { createObsidianHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { FIELD_LITERATURE_NOTE_PROFILE } from "@zotlit/plugin-kernel/constants.ts";
import { attachmentImportFixture } from "@zotlit/plugin-services/desktop/attachment-import/__fixtures__/attachment-import.ts";
import { AttachmentCopyError } from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import type {
  AttachmentImport,
  AttachmentImportBatch,
} from "@zotlit/plugin-services/obsidian/attachment-import/tag.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";
import {
  inProcessReadsService,
  memoryOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import { NoteImportMintError, NoteImportParseError } from "./service.ts";

import { childNote } from "#__fixtures__/note-import/child-note.ts";
import { noteImporterOver } from "#__fixtures__/note-import/importer.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { childNoteLink } from "#obsidian/note-import/child-note-link.ts";

const ATTACHMENT_URI = "http://zotero.org/users/local/XmplLib8/items/ATCH2345";

function excerpt(color = "#2ea8e5"): string {
  const payload = encodeURIComponent(
    JSON.stringify({
      attachmentURI: ATTACHMENT_URI,
      annotationKey: "ANNT2345",
      color,
    }),
  );
  return `<span class="highlight" data-annotation="${payload}">excerpt</span>`;
}

const image = (key: string) => ({
  html: `<p><img data-attachment-key="${key}" alt=""></p>`,
  attachmentKey: key,
});

const excerptParagraph = {
  html: `<p>${excerpt()}</p>`,
  soleAnnotationKey: "ANNT2345",
};

const NOTE_BODY = childNote({ html: "<h1>Methods</h1><p>body</p>" });
const ANNOTATION_NOTE = childNote(excerptParagraph);
const MIXED_NOTE = childNote(excerptParagraph, {
  html: `<p>lead-in ${excerpt()}</p>`,
});
const BLUE_EXCERPT_LINK =
  "[==🔵excerpt==](zotero://open/library/items/ATCH2345?annotation=ANNT2345)";

const SEED = `
  insert into libraries (libraryID, type) values (1, 'user'), (2, 'group');
  insert into groups (groupID, libraryID, name) values (42, 2, 'Team');
  insert into itemTypes (itemTypeID, typeName)
    values (1, 'journalArticle'), (2, 'attachment'), (3, 'note'),
           (4, 'annotation');
  insert into items (itemID, itemTypeID, dateAdded, dateModified, libraryID, key)
    values
      (1, 1, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'PRNT2345'),
      (50, 3, '2024-01-01 10:00:00', '2024-02-03 08:30:00', 1, 'NOTE1234'),
      (51, 3, '2024-01-01 10:00:00', '2024-02-03 08:30:00', 1, 'NOTE0001'),
      (52, 3, '2024-01-01 10:00:00', '2024-02-03 08:30:00', 1, 'NOTE0002'),
      (60, 3, '2024-01-01 10:00:00', '2024-02-03 08:30:00', 2, 'NOTE1234'),
      (10, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ATCH2345'),
      (70, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 2, 'ATCH2345'),
      (11, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'MGNE2345'),
      (12, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'MGTW2345'),
      (13, 2, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'MGST2345'),
      (100, 4, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 1, 'ANNT2345'),
      (110, 4, '2024-01-01 00:00:00', '2024-01-01 00:00:00', 2, 'ANNT2345');
  insert into itemNotes (itemID, parentItemID, note, title)
    values (50, 1, '${NOTE_BODY}', 'Methods'),
           (51, 1, '${NOTE_BODY}', 'Methods'),
           (52, 1, '${NOTE_BODY}', 'Methods'),
           (60, null, '${NOTE_BODY}', 'Methods');
  insert into itemAttachments (itemID, parentItemID, linkMode, contentType, path)
    values (10, 1, 0, 'application/pdf', 'storage:paper.pdf'),
           (70, null, 0, 'application/pdf', 'storage:paper.pdf'),
           (11, 50, 2, 'image/png', '/elsewhere/one.png'),
           (12, 50, 2, 'image/png', '/elsewhere/two.png'),
           (13, 50, 4, 'image/png', 'storage:image.png');
  insert into itemAnnotations (
    itemID, parentItemID, type, text, comment, color, pageLabel, sortIndex,
    position, isExternal
  )
    values
      (100, 10, 1, 'personal', null, '#ffd400', '1', '00000|000000|00000',
       '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0),
      (110, 70, 1, 'group', null, '#ffd400', '1', '00000|000000|00000',
       '{"pageIndex":0,"rects":[[0,0,1,1]]}', 0);
`;

const suiteReads = inProcessReadsService(memoryOpener(() => SEED).open);
afterAll(() => suiteReads[Symbol.asyncDispose]());
const { reads } = await suiteReads.ready;

function makeNote(overrides: Partial<ReturnType<typeof baseNote>> = {}) {
  const base = baseNote({
    key: overrides.key,
    groupID: overrides.groupID,
  });
  return { ...base, ...overrides };
}

function baseNote(overrides?: { key?: string; groupID?: number | null }) {
  const key = overrides?.key ?? "NOTE1234";
  const groupID = overrides?.groupID ?? null;
  return {
    itemID: 50,
    libraryID: USER_LIBRARY_ID,
    groupID,
    parentItemID: 1,
    key,
    indexedKey: formatIndexedKey(key, groupID),
    title: "Methods",
    note: NOTE_BODY,
    dateAdded: rowInstant("2024-01-01T10:00:00Z"),
    dateModified: rowInstant("2024-02-03T08:30:00Z"),
  };
}

function makeApp(
  propertiesByPath: Readonly<Record<string, Record<string, unknown>>> = {},
) {
  const host = createObsidianHost(
    Object.fromEntries(
      Object.entries(propertiesByPath).map(([path, properties]) => [
        path,
        noteText(properties),
      ]),
    ),
  );
  const app = {
    ...host.app,
    fileManager: {
      generateMarkdownLink: (...args: unknown[]) => {
        const file = args[0] as TFile;
        const alias = args[3] as string | undefined;
        return `[[${file.path}|${alias ?? ""}]]`;
      },
    },
  };
  return {
    app,
    host,
    create: vi.spyOn(host.vault, "create"),
    createFolder: vi.spyOn(host.vault, "createFolder"),
    process: vi.spyOn(host.vault, "process"),
  };
}

function noteText(properties: Record<string, unknown>): string {
  return Object.keys(properties).length === 0
    ? ""
    : `---\n${stringifyYaml(properties)}---\n`;
}

function makeAttachmentImport() {
  const commit = vi.fn<AttachmentImportBatch["commit"]>(() =>
    Effect.succeed(new Map()),
  );
  const link = vi.fn<AttachmentImportBatch["link"]>(
    ({ vaultName }) =>
      () =>
        `[[${vaultName}]]`,
  );
  const batch: AttachmentImportBatch = { link, commit };
  const prepare = vi.fn(
    (..._args: Parameters<AttachmentImport["Service"]["prepare"]>) =>
      Effect.succeed(batch),
  );
  return { prepare, commit, link, batch };
}

const makeBlockingAttachmentImport = () =>
  attachmentImportFixture({
    defaults,
    dataDir: "/nonexistent-zotero-data",
    baseAttachmentPath: null,
  }).pipe(Effect.map(({ service }) => service));

const makeService = Effect.fnUntraced(function* (
  app: ReturnType<typeof makeApp>["app"],
  options: {
    existing?: TFile[];
    literatureNotes?: TFile[];
    attachmentImport?: Pick<AttachmentImport["Service"], "prepare">;
    template?: Pick<
      TemplateOperations,
      "render" | "renderCitation" | "renderProfileAnnotation"
    >;
  } = {},
) {
  let current: Settings = defaults;
  const importer = yield* noteImporterOver({
    profile: profileReader(() => current, app.metadataCache),
    vault: app.vault,
    workspace: app.workspace,
    noteIndex: {
      getImportedNoteByNoteKey: () => options.existing ?? [],
      getNotesByItemKey: () => options.literatureNotes ?? [],
    },
    template:
      options.template ??
      stubService<
        Pick<
          TemplateOperations,
          "render" | "renderCitation" | "renderProfileAnnotation"
        >
      >("Template", {
        render: () => "[@cite]",
        renderCitation: () => "[@cite]",
        renderProfileAnnotation: () => "profile annotation",
      }),
    zoteroPref: { dataDir: "/data", baseAttachmentPath: null },
    attachmentImport: options.attachmentImport ?? makeAttachmentImport(),
  });
  return {
    importNote: (
      note: Parameters<typeof importer.importNote>[0],
      importOptions: Parameters<typeof importer.importNote>[1],
    ) =>
      Effect.suspend(() => {
        current = importOptions.settings;
        return importer.importNote(note, importOptions);
      }),
    prepareExplicitImport: (
      note: Parameters<typeof importer.prepareExplicitImport>[0],
      prepareOptions: Parameters<typeof importer.prepareExplicitImport>[1],
    ) =>
      Effect.suspend(() => {
        current = profileSettings();
        return importer.prepareExplicitImport(note, prepareOptions);
      }),
  };
});

function importSettings(
  bindings: Partial<ResolvedLiteratureNoteProfileBindings> = {},
): Settings {
  return {
    ...defaults,
    "note.default-profile": {
      ...defaults["note.default-profile"],
      bindings: {
        ...defaults["note.default-profile"].bindings,
        "note.import-folder": "Imported",
        ...bindings,
      },
    },
  };
}

const PROFILE_A = "Bk3Qn7XvT2Lp" as ProfileId;
const PROFILE_B = "Rz9Wm4YfH6Kd" as ProfileId;

function profileSettings(): Settings {
  return {
    ...defaults,
    profiles: [
      {
        id: PROFILE_A,
        label: "Law",
        bindings: {
          "note.import-folder": "Law/Imported",
          "note.import-colored-highlights": true,
          "note.import-annotations-as-template": false,
        },
      },
      {
        id: PROFILE_B,
        label: "History",
        bindings: {
          "note.import-folder": "History/Imported",
          "note.import-colored-highlights": false,
          "note.import-annotations-as-template": true,
        },
      },
    ],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("NoteImporter", () => {
  it.effect(
    "skips when an existing note changes Profile after its import preview",
    () =>
      Effect.gen(function* () {
        const { app, host, process } = makeApp({
          "Imported/Existing.md": {
            [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_A,
          },
        });
        const target = host.file("Imported/Existing.md");
        const service = yield* makeService(app, { existing: [target] });
        const prepared = yield* service.prepareExplicitImport(makeNote(), {
          reads,
        });
        host.vault.modifyFile(
          target.path,
          noteText({ [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_B }),
        );

        const importResult = yield* prepared.import(makeNote(), {
          reads,
          settings: profileSettings(),
        });
        expect(importResult).toBe("skipped");
        expect(process).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "refuses an unknown orphan Profile before preparing any writes",
    () =>
      Effect.gen(function* () {
        const { app, create, createFolder } = makeApp();
        const error = yield* Effect.flip(
          (yield* makeService(app)).prepareExplicitImport(makeNote(), {
            reads,
            orphanProfile: "Qt5Nb8ZcV3Jm" as ProfileId,
          }),
        );
        expect(error).toMatchObject({
          name: "NoteImportProfileError",
          diagnostic: { stamp: "Qt5Nb8ZcV3Jm", indexedKey: "NOTE1234" },
        });
        expect(create).not.toHaveBeenCalled();
        expect(createFolder).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "skips a collision at the previewed path without overwriting or copying attachments",
    () =>
      Effect.gen(function* () {
        const { app, host, create, process } = makeApp();
        const attachmentImport = makeAttachmentImport();
        const prepared = yield* (yield* makeService(app, {
          attachmentImport,
        })).prepareExplicitImport(makeNote(), {
          reads,
          orphanProfile: PROFILE_A,
        });
        host.vault.createFile(prepared.path, "Arrived after preview");

        const importResult = yield* prepared.import(makeNote(), {
          reads,
          settings: profileSettings(),
        });
        expect(importResult).toBe("skipped");
        expect(create).not.toHaveBeenCalled();
        expect(host.vault.contents.get(prepared.path)).toBe(
          "Arrived after preview",
        );
        expect(process).not.toHaveBeenCalled();
        expect(attachmentImport.commit).not.toHaveBeenCalled();
      }),
  );

  it.effect.each(["existing", "parent"] as const)(
    "skips a prepared orphan if a %s note appears before confirmation",
    (source) =>
      Effect.gen(function* () {
        const { app, host, create, process } = makeApp();
        const existing: TFile[] = [];
        const literatureNotes: TFile[] = [];
        const service = yield* makeService(app, { existing, literatureNotes });
        const note = makeNote();
        const prepared = yield* service.prepareExplicitImport(note, {
          reads,
          orphanProfile: PROFILE_A,
        });
        (source === "existing" ? existing : literatureNotes).push(
          host.vault.createFile("Arrived.md", ""),
        );

        const importResult = yield* prepared.import(note, {
          reads,
          settings: profileSettings(),
        });
        expect(importResult).toBe("skipped");
        expect(create).not.toHaveBeenCalled();
        expect(process).not.toHaveBeenCalled();
      }),
  );

  const importWithOrphanChoice = Effect.fnUntraced(function* (
    source: "existing" | "parent",
  ) {
    const { app, host, create } = makeApp({
      "History/Existing.md": { [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_B },
    });
    const target = host.file("History/Existing.md");
    const service = yield* makeService(
      app,
      source === "existing"
        ? { existing: [target] }
        : { literatureNotes: [target] },
    );
    const prepared = yield* service.prepareExplicitImport(makeNote(), {
      reads,
      orphanProfile: PROFILE_A,
    });

    expect(prepared.source).toBe(source);
    expect(prepared.profile.selector).toBe(PROFILE_B);
    yield* prepared.import(makeNote(), {
      reads,
      settings: profileSettings(),
    });
    return { host, create, target, prepared };
  });

  it.effect(
    "keeps the existing Profile when an orphan choice is supplied",
    () =>
      Effect.gen(function* () {
        const { host, create, target, prepared } =
          yield* importWithOrphanChoice("existing");
        expect(prepared.path).toBe(target.path);
        expect(create).not.toHaveBeenCalled();
        expect(host.text(target.path)).toContain("History (Rz9Wm4YfH6Kd)");
      }),
  );

  it.effect("keeps the parent Profile when an orphan choice is supplied", () =>
    Effect.gen(function* () {
      const { create, prepared } = yield* importWithOrphanChoice("parent");
      expect(prepared.path.startsWith("History/Imported/Methods_")).toBe(true);
      expect(create.mock.calls[0]![0]).toBe(prepared.path);
      expect(create.mock.calls[0]![1]).toContain("History (Rz9Wm4YfH6Kd)");
    }),
  );

  it.effect(
    "prepares an orphan under its chosen Profile without writes and imports at the previewed path",
    () =>
      Effect.gen(function* () {
        const { app, create, createFolder } = makeApp();
        const service = yield* makeService(app);
        const note = { ...makeNote(), parentItemID: null };
        const prepared = yield* service.prepareExplicitImport(note, {
          reads,
          orphanProfile: PROFILE_A,
        });

        expect(prepared.source).toBe("orphan");
        expect(prepared.profile.selector).toBe(PROFILE_A);
        expect(prepared.path.startsWith("Law/Imported/Methods_")).toBe(true);
        expect(create).not.toHaveBeenCalled();
        expect(createFolder).not.toHaveBeenCalled();

        const importResult = yield* prepared.import(note, {
          reads,
          settings: profileSettings(),
        });
        expect(importResult).toBe("created");
        expect(create.mock.calls[0]![0]).toBe(prepared.path);
        expect(create.mock.calls[0]![1]).toContain(
          `${FIELD_LITERATURE_NOTE_PROFILE}: Law (Bk3Qn7XvT2Lp)`,
        );
      }),
  );

  it.effect(
    "creates a flat mirror in the import folder and commits its copies",
    () =>
      Effect.gen(function* () {
        const { app, create, createFolder } = makeApp();
        const attachmentImport = makeAttachmentImport();

        const importNoteResult = yield* (yield* makeService(app, {
          attachmentImport,
        })).importNote(makeNote(), {
          reads,
          settings: importSettings(),
        });
        expect(importNoteResult).toBe("created");

        expect(createFolder).toHaveBeenCalledExactlyOnceWith("Imported");
        const [path, content] = create.mock.calls[0]!;
        expect(path).toMatch(/^Imported\/Methods_[\w-]{6}\.md$/);
        expect(content).toContain("zotero-note-key: NOTE1234");
        expect(content).toMatch(
          /\ndate: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}\n/,
        );
        expect(content.endsWith("---\n# Methods\n\nbody")).toBe(true);
        expect(attachmentImport.commit).toHaveBeenCalledOnce();
      }),
  );

  it.effect(
    "commits the copies of a note whose write an interrupt reached while it was pending",
    () =>
      Effect.gen(function* () {
        const { app, host, create } = makeApp();
        const attachmentImport = makeAttachmentImport();
        const started = Promise.withResolvers<void>();
        const held = Promise.withResolvers<void>();
        const write = host.vault.create.bind(host.vault);
        create.mockImplementationOnce(async (...args) => {
          started.resolve();
          await held.promise;
          return write(...args);
        });
        const service = yield* makeService(app, { attachmentImport });
        const running = yield* service
          .importNote(makeNote(), { reads, settings: importSettings() })
          .pipe(Effect.forkChild({ startImmediately: true }));
        yield* Effect.promise(() => started.promise);
        const interrupted = yield* Fiber.interrupt(running).pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        held.resolve();
        yield* Fiber.join(interrupted);

        expect(host.text(create.mock.calls[0]![0])).toContain(
          "zotero-note-key: NOTE1234",
        );
        expect(attachmentImport.commit).toHaveBeenCalledOnce();
      }),
  );

  it.effect(
    "mints a bare root-relative path when the import folder is the vault root",
    () =>
      Effect.gen(function* () {
        const { app, create, createFolder } = makeApp();

        yield* (yield* makeService(app)).importNote(makeNote(), {
          reads,
          settings: importSettings({ "note.import-folder": "" }),
        });

        expect(create.mock.calls[0]![0]).toMatch(/^Methods_[\w-]{6}\.md$/);
        expect(createFolder).not.toHaveBeenCalled();
      }),
  );

  it.effect("scopes the identity key by groupID", () =>
    Effect.gen(function* () {
      const { app, create } = makeApp();

      yield* (yield* makeService(app)).importNote(
        makeNote({ groupID: 42, libraryID: 2 }),
        {
          reads,
          settings: importSettings(),
        },
      );

      expect(create.mock.calls[0]![1]).toContain(
        "zotero-note-key: NOTE1234g42",
      );
    }),
  );

  it.effect(
    "throws NoteImportMintError when the minted path is already occupied",
    () =>
      Effect.gen(function* () {
        const { app, host } = makeApp({ "occupied.md": {} });
        const occupied = host.file("occupied.md");
        vi.spyOn(host.vault, "getAbstractFileByPath").mockImplementation(
          (path) => (path.endsWith(".md") ? occupied : null),
        );

        const error = yield* Effect.flip(
          (yield* makeService(app)).importNote(makeNote(), {
            reads,
            settings: importSettings(),
          }),
        );
        expect(error).toBeInstanceOf(NoteImportMintError);
      }),
  );

  it.effect(
    "falls back to a key-based name when the title sanitizes to empty",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();

        yield* (yield* makeService(app)).importNote(
          makeNote({ title: "..." }),
          {
            reads,
            settings: importSettings(),
          },
        );

        expect(create.mock.calls[0]![0]).toMatch(
          /^Imported\/zotero_note_NOTE1234_[\w-]{6}\.md$/,
        );
      }),
  );

  it.effect(
    "renders annotations through the template when the setting is on, with the images of the note's batch under the names that Zotero gave them",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();
        const attachmentImport = makeAttachmentImport();
        const before = "file:///data/a%20long%20name.png";
        const now = "file:///data/a%20long.png";
        attachmentImport.link.mockReturnValue(() => `[image](${before})`);
        attachmentImport.commit.mockReturnValue(
          Effect.succeed(new Map([[before, now]])),
        );
        const template = stubService<
          Pick<
            TemplateOperations,
            "render" | "renderCitation" | "renderProfileAnnotation"
          >
        >("Template", {
          render: () => "[@cite]",
          renderCitation: () => "[@cite]",
          renderProfileAnnotation: (data) =>
            `> [!note]\n>\n> callout ${"text" in data && typeof data.text === "string" ? data.text : ""}`,
        });

        yield* (yield* makeService(app, {
          attachmentImport,
          template,
        })).importNote(
          makeNote({
            note: childNote(excerptParagraph, image("MGST2345")),
          }),
          {
            reads,
            settings: importSettings({
              "note.import-annotations-as-template": true,
            }),
          },
        );

        const content = create.mock.calls[0]![1];
        expect(content).toContain("> [!note]\n>\n> callout personal");
        expect(content).not.toContain("callout group");
        expect(content).toContain(`![image](${now})`);
        expect(attachmentImport.link).toHaveBeenCalledExactlyOnceWith({
          subject: { kind: "file", key: "MGST2345", name: "image.png" },
          path: "/data/storage/MGST2345/image.png",
          origin: "storage",
          vaultName: "MGST2345-image.png",
          record: {
            whenAbsent: "missing",
            librarySyncsFiles: true,
            downloadPending: false,
            syncedMd5: null,
            serverMd5: null,
            fileName: "image.png",
          },
        });
        expect(attachmentImport.commit).toHaveBeenCalledExactlyOnceWith([]);
      }),
  );

  it.effect(
    "renders annotation paragraphs through the imported note's Profile",
    () =>
      Effect.gen(function* () {
        const renderProfileAnnotation = vi.fn();
        const template = stubService<
          Pick<
            TemplateOperations,
            "render" | "renderCitation" | "renderProfileAnnotation"
          >
        >("Template", {
          render: () => "[@cite]",
          renderCitation: () => "[@cite]",
          renderProfileAnnotation: (data, options) => {
            renderProfileAnnotation(data, options);
            return "profile annotation";
          },
        });
        const { app, host } = makeApp({
          "History/Imported/Existing.md": {
            [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_B,
          },
        });

        const target = host.file("History/Imported/Existing.md");

        yield* (yield* makeService(app, { template })).importNote(
          makeNote({ note: ANNOTATION_NOTE }),
          { reads, settings: profileSettings(), targetFile: target },
        );

        expect(host.text(target.path)).toContain("profile annotation");
        expect(renderProfileAnnotation).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ text: "personal" }),
          {
            profile: objectContaining({
              selector: PROFILE_B,
              label: "History",
              stamp: "History (Rz9Wm4YfH6Kd)",
            }),
          },
        );
      }),
  );

  it.effect(
    "keeps annotation paragraphs as inline marks when the setting is off",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();
        const renderProfileAnnotation = vi.fn(() => "profile annotation");
        const template = stubService<
          Pick<
            TemplateOperations,
            "render" | "renderCitation" | "renderProfileAnnotation"
          >
        >("Template", {
          render: () => "[@cite]",
          renderCitation: () => "[@cite]",
          renderProfileAnnotation,
        });

        yield* (yield* makeService(app, { template })).importNote(
          makeNote({ note: ANNOTATION_NOTE }),
          { reads, settings: importSettings() },
        );

        const content = create.mock.calls[0]![1];
        expect(content).toContain('<mark class="zotlit-hl" data-color="blue"');
        expect(content).not.toContain("profile annotation");
        expect(renderProfileAnnotation).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "writes highlights with the colored highlight toggle and mappings",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();
        const mappings = {
          blue: { output: "custom", customEmoji: "👩‍🔬" },
        } as const;

        yield* (yield* makeService(app)).importNote(
          makeNote({ note: ANNOTATION_NOTE }),
          {
            reads,
            settings: {
              ...importSettings({ "note.import-colored-highlights": true }),
              "note.import-highlight-mappings": mappings,
            },
          },
        );

        expect(create.mock.calls[0]![1]).toContain(
          "[==👩‍🔬excerpt==](zotero://open/library/items/ATCH2345?annotation=ANNT2345)",
        );
      }),
  );

  it.effect(
    "writes no note when an image cannot be given, and names each",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();
        const attachmentImport = yield* makeBlockingAttachmentImport();
        const service = yield* makeService(app, { attachmentImport });
        const images = childNote(
          image("MGNE2345"),
          image("GNNE2345"),
          image("MGTW2345"),
        );

        const error = yield* Effect.flip(
          service.importNote(makeNote({ note: images }), {
            reads,
            settings: importSettings(),
          }),
        );
        const inElsewhere = (key: string, name: string) => ({
          subject: { kind: "file", key, name },
          problem: { reason: "folder-not-approved", folder: "/elsewhere" },
        });
        expect(error).toMatchObject({
          _tag: "ZoteroFilesRefused",
          refusals: [
            {
              subject: { kind: "file", key: "GNNE2345", name: "GNNE2345" },
              problem: { reason: "missing" },
            },
            inElsewhere("MGNE2345", "one.png"),
            inElsewhere("MGTW2345", "two.png"),
          ],
        });
        expect(create).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "overwrites an existing note without creating the import folder",
    () =>
      Effect.gen(function* () {
        const { app, host, create, createFolder, process } = makeApp({
          "Notes/Existing.md": {},
        });
        const target = host.file("Notes/Existing.md");
        const service = yield* makeService(app);

        const outcome = yield* service.importNote(makeNote(), {
          reads,
          settings: importSettings(),
          targetFile: target,
        });

        expect(outcome).toBe("overwritten");
        expect(process).toHaveBeenCalledOnce();
        expect(create).not.toHaveBeenCalled();
        expect(createFolder).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "follows and re-emits the existing stamp on whole-body overwrite",
    () =>
      Effect.gen(function* () {
        const { app, host, createFolder } = makeApp({
          "Imported/Existing.md": {
            [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_A,
          },
        });
        const target = host.file("Imported/Existing.md");
        const service = yield* makeService(app);

        yield* service.importNote(makeNote({ note: ANNOTATION_NOTE }), {
          reads,
          settings: profileSettings(),
          targetFile: target,
        });

        expect(host.text(target.path)).toContain(
          `${FIELD_LITERATURE_NOTE_PROFILE}: Law (Bk3Qn7XvT2Lp)`,
        );
        expect(host.text(target.path)).toContain(BLUE_EXCERPT_LINK);
        expect(createFolder).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "refreshes a stale hint to the Profile's current label on re-import",
    () =>
      Effect.gen(function* () {
        const { app, host } = makeApp({
          "Imported/Existing.md": {
            [FIELD_LITERATURE_NOTE_PROFILE]: `Statutes (${PROFILE_A})`,
          },
        });
        const target = host.file("Imported/Existing.md");
        const service = yield* makeService(app);

        yield* service.importNote(makeNote(), {
          reads,
          settings: profileSettings(),
          targetFile: target,
        });

        expect(host.text(target.path)).toContain(
          `${FIELD_LITERATURE_NOTE_PROFILE}: Law (Bk3Qn7XvT2Lp)`,
        );
      }),
  );

  it.effect("treats a stampless overwrite as the default Profile", () =>
    Effect.gen(function* () {
      const { app, host } = makeApp({ "Imported/Existing.md": {} });
      const target = host.file("Imported/Existing.md");
      const settings: Settings = {
        ...defaults,
        "note.default-profile": {
          ...defaults["note.default-profile"],
          bindings: {
            ...defaults["note.default-profile"].bindings,
            "note.import-colored-highlights": true,
          },
        },
      };
      const service = yield* makeService(app);

      yield* service.importNote(makeNote({ note: ANNOTATION_NOTE }), {
        reads,
        settings,
        targetFile: target,
      });

      expect(host.text(target.path)).toContain(BLUE_EXCERPT_LINK);
      expect(host.text(target.path)).not.toContain(
        FIELD_LITERATURE_NOTE_PROFILE,
      );
    }),
  );

  it.effect("converts one mixed batch under each Imported Note stamp", () =>
    Effect.gen(function* () {
      const { app, host } = makeApp({
        "Imported/First.md": { [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_A },
        "Imported/Second.md": { [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_B },
      });
      const first = host.file("Imported/First.md");
      const second = host.file("Imported/Second.md");
      const service = yield* makeService(app);
      const settings = profileSettings();

      yield* Effect.all(
        [
          service.importNote(makeNote({ key: "NOTE0001", note: MIXED_NOTE }), {
            reads,
            settings,
            targetFile: first,
          }),
          service.importNote(makeNote({ key: "NOTE0002", note: MIXED_NOTE }), {
            reads,
            settings,
            targetFile: second,
          }),
        ],
        { concurrency: 1 },
      );

      const law = host.text(first.path);
      expect(law).toContain(
        `${BLUE_EXCERPT_LINK}\n\nlead-in ${BLUE_EXCERPT_LINK}`,
      );
      expect(law).not.toContain("profile annotation");
      const history = host.text(second.path);
      expect(history).toContain(
        'profile annotation\n\nlead-in [<mark class="zotlit-hl" data-color="blue"',
      );
      expect(history).not.toContain("==");
    }),
  );

  it.effect(
    "refuses an unknown Imported Note stamp with a recovery diagnostic",
    () =>
      Effect.gen(function* () {
        const unknown = "Qt5Nb8ZcV3Jm";
        const { app, host, process } = makeApp({
          "Imported/Unknown.md": { [FIELD_LITERATURE_NOTE_PROFILE]: unknown },
        });
        const target = host.file("Imported/Unknown.md");
        const service = yield* makeService(app);

        const error = yield* Effect.flip(
          service.importNote(makeNote(), {
            reads,
            settings: profileSettings(),
            targetFile: target,
          }),
        );
        expect(error).toMatchObject({
          name: "NoteImportProfileError",
          diagnostic: {
            code: "unknown-literature-note-profile",
            recovery: { action: "switch-profile" },
            stamp: unknown,
            path: target.path,
          },
        });
        expect(process).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "keeps the parent Literature Note path and kind when a new child inherits an unavailable Profile",
    () =>
      Effect.gen(function* () {
        const { app, host, create, process } = makeApp({
          "Literature/Parent.md": {
            [FIELD_LITERATURE_NOTE_PROFILE]: "Missing",
          },
        });
        const parent = host.file("Literature/Parent.md");
        const service = yield* makeService(app, { literatureNotes: [parent] });
        const error = yield* Effect.flip(
          service.importNote(makeNote(), {
            reads,
            settings: profileSettings(),
          }),
        );
        expect(error).toMatchObject({
          imported: false,
          diagnostic: {
            path: parent.path,
            recovery: { action: "switch-profile" },
          },
        });
        expect(create).not.toHaveBeenCalled();
        expect(process).not.toHaveBeenCalled();
      }),
  );

  it.effect(
    "copies the parent Literature Note stamp on explicit attached-note creation",
    () =>
      Effect.gen(function* () {
        const { app, host, create } = makeApp({
          "Law/Parent.md": { [FIELD_LITERATURE_NOTE_PROFILE]: PROFILE_A },
        });
        const literatureNote = host.file("Law/Parent.md");
        const service = yield* makeService(app, {
          literatureNotes: [literatureNote],
        });

        yield* service.importNote(makeNote(), {
          reads,
          settings: profileSettings(),
        });

        expect(create.mock.calls[0]![0]).toMatch(/^Law\/Imported\//);
        expect(create.mock.calls[0]![1]).toContain(
          `${FIELD_LITERATURE_NOTE_PROFILE}: Law (Bk3Qn7XvT2Lp)`,
        );
      }),
  );

  it("links a Child Note to its Imported Note by identity", () => {
    const { app, host, create } = makeApp({
      "Imported/Old name_abc123.md": {},
    });
    const existing = host.file("Imported/Old name_abc123.md");
    const link = childNoteLink(
      {
        importedNote: () => existing,
        link: (file, sourcePath, options) =>
          app.fileManager.generateMarkdownLink(
            file,
            sourcePath,
            options?.subpath,
            options?.alias,
          ),
      },
      makeNote({ title: "Renamed" }),
      "Literature/Paper.md",
    );

    expect(link.indexedKey).toBe("NOTE1234");
    expect(link.noteLink()).toBe("[[Imported/Old name_abc123.md|Renamed]]");
    expect(link.noteLink("Summary")).toBe(
      "[[Imported/Old name_abc123.md|Summary]]",
    );
    expect(create).not.toHaveBeenCalled();
  });

  it("links a Child Note with no Imported Note to Zotero and writes nothing", () => {
    const { app, create, createFolder } = makeApp();
    const deps: ChildNoteLinkDeps = {
      importedNote: () => undefined,
      link: (file, sourcePath, options) =>
        app.fileManager.generateMarkdownLink(
          file,
          sourcePath,
          options?.subpath,
          options?.alias,
        ),
    };

    const personal = childNoteLink(
      deps,
      makeNote({ title: "Methods [draft]" }),
      "Literature/Paper.md",
    );
    const group = childNoteLink(
      deps,
      { ...makeNote({ groupID: 42, libraryID: 2 }), title: null },
      "Literature/Paper.md",
    );

    expect(personal.noteLink()).toBe(
      "[Methods \\[draft\\]](zotero://select/library/items/NOTE1234)",
    );
    expect(personal.noteLink("Summary", "#Heading")).toBe(
      "[Summary](zotero://select/library/items/NOTE1234)",
    );
    expect(group.noteLink()).toBe(
      "[NOTE1234](zotero://select/groups/42/items/NOTE1234)",
    );
    expect(create).not.toHaveBeenCalled();
    expect(createFolder).not.toHaveBeenCalled();
  });

  it.effect(
    "uses the default Profile when an attached note has no Literature Note",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();
        const service = yield* makeService(app);

        yield* service.importNote(makeNote(), {
          reads,
          settings: profileSettings(),
        });

        expect(create.mock.calls[0]![0]).toMatch(/^zotero_notes\//);
        expect(create.mock.calls[0]![1]).not.toContain(
          FIELD_LITERATURE_NOTE_PROFILE,
        );
      }),
  );

  it.effect("holds at most 16 note writes at once across callers", () =>
    Effect.gen(function* () {
      const { app, create } = makeApp();
      const base = makeAttachmentImport();
      const gate = Promise.withResolvers<void>();
      const full = Promise.withResolvers<void>();
      let started = 0;
      const prepare = vi.fn((...args: Parameters<typeof base.prepare>) =>
        Effect.promise(async () => {
          started += 1;
          if (started === 16) full.resolve();
          await gate.promise;
        }).pipe(Effect.andThen(base.prepare(...args))),
      );
      const service = yield* makeService(app, {
        attachmentImport: { prepare },
      });
      const writes = yield* Effect.forEach(
        Array.from({ length: 17 }, (_, i) => i),
        () =>
          Effect.forkChild(
            service.importNote(makeNote(), {
              reads,
              settings: importSettings(),
            }),
          ),
        { concurrency: 1 },
      );

      yield* Effect.promise(() => full.promise);
      expect(started).toBe(16);
      gate.resolve();
      for (const write of writes) {
        const writeResult = yield* Fiber.join(write);
        expect(writeResult).toBe("created");
      }
      expect(started).toBe(17);
      expect(create).toHaveBeenCalledTimes(17);
    }),
  );

  it.effect("fails with the typed error of a failed attachment copy", () =>
    Effect.gen(function* () {
      const { app, create } = makeApp();
      const { batch } = makeAttachmentImport();
      const copyFailed = AttachmentCopyError.make({
        message: "EACCES: permission denied",
        cause: new Error("EACCES: permission denied"),
      });
      const service = yield* makeService(app, {
        attachmentImport: {
          prepare: () =>
            Effect.succeed({ ...batch, commit: () => Effect.fail(copyFailed) }),
        },
      });

      const error = yield* Effect.flip(
        service.importNote(makeNote(), {
          reads,
          settings: importSettings(),
        }),
      );

      expect(error).toBe(copyFailed);
      expect(create).not.toHaveBeenCalled();
    }),
  );

  it.effect(
    "fails with a typed error that keeps what the note conversion threw",
    () =>
      Effect.gen(function* () {
        const { app, create } = makeApp();
        const renderFailed = new Error("Citation Template failed");
        const template = stubService<
          Pick<
            TemplateOperations,
            "render" | "renderCitation" | "renderProfileAnnotation"
          >
        >("Template", {
          render: () => "[@cite]",
          renderCitation: () => {
            throw renderFailed;
          },
          renderProfileAnnotation: () => "profile annotation",
        });
        const service = yield* makeService(app, { template });
        const citation = encodeURIComponent(
          JSON.stringify({
            citationItems: [
              {
                uris: ["http://zotero.org/users/local/XmplLib8/items/PRNT2345"],
              },
            ],
            properties: {},
          }),
        );
        const note = makeNote({
          note: childNote({
            html: `<p><span class="citation" data-citation="${citation}">(cite)</span></p>`,
            citedIndexedKey: "PRNT2345",
          }),
        });

        const error = yield* Effect.flip(
          service.importNote(note, {
            reads,
            settings: importSettings(),
          }),
        );

        expect(error).toBeInstanceOf(NoteImportParseError);
        expect(error).toMatchObject({
          cause: renderFailed,
          message: "Citation Template failed",
        });
        expect(create).not.toHaveBeenCalled();
      }),
  );
});
