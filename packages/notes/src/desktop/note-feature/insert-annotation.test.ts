import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import {
  Effect,
  FileSystem,
  Fiber,
  Layer,
  Option,
  SubscriptionRef,
} from "effect";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { App, TFile } from "obsidian";
import { FileSystemAdapter } from "obsidian";
import { describe, expect, vi } from "vitest";

import { availableOutcome } from "@zotlit/annotations/__fixtures__/excerpt-image/outcome.ts";
import { redPng } from "@zotlit/annotations/__fixtures__/excerpt-image/png.ts";
import { layerReaderRefusingLoads } from "@zotlit/annotations/__fixtures__/pdf-engine.ts";
import { PNG_FORMAT } from "@zotlit/annotations/core/excerpt-image/format.ts";
import { layerExcerptPreparation } from "@zotlit/annotations/desktop/excerpt-image/prepare.ts";
import { insertOutcomeMessage } from "@zotlit/annotations/obsidian/annot-view/drag-insert.ts";
import { AnnotationNoteActions } from "@zotlit/annotations/obsidian/annot-view/note-actions.ts";
import type { AnnotationList } from "@zotlit/annotations/obsidian/annotation-repository/core/model.ts";
import { AnnotationRepository } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type { AnnotationRecord } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { ExcerptImageService } from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import type {
  ExcerptOutcome,
  ExcerptRequest,
} from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { vaultExcerpt } from "@zotlit/annotations/obsidian/excerpt-image/vault-image.ts";
import type { Annotation } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import type { FileManagerSource } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { layerZoteroDownloads } from "@zotlit/plugin-services/__fixtures__/zotero-file-download.ts";
import { ZoteroDownloadCancelled } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { ZoteroPrefSnapshot } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { UseLedger } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import type { Use } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";
import { layerVaultDiskOver } from "@zotlit/plugin-shell/desktop/__fixtures__/vault-disk.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";
import {
  DEFAULT_ANNOTATION_ETA,
  DEFAULT_ANNOTATION_LIQUID,
  TemplateFacade,
} from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { AnnotationInsertOptions } from "./insert-annotation.ts";
import { prepareAnnotationInsert } from "./insert-annotation.ts";
import { layerAnnotationNoteActions } from "./view-actions.ts";

import { templatesReady } from "#__fixtures__/compiled-templates.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { Profile, ProfileOperationError } from "#obsidian/profile/service.ts";
import { Template, templateFailure } from "#obsidian/template/service.ts";

const card: AnnotationRecord = {
  key: "FDRFQ7C2",
  parentKey: "RGRPDF24",
  type: "image",
  color: "#ffd400",
  comment: null,
  text: null,
  pageLabel: "3",
  sortIndex: "00000|000000|00000",
  tags: ["api-tag"],
  version: 9,
  lock: null,
  position: { kind: "pdf-rects", pageIndex: 2, rects: [[1, 2, 30, 40]] },
};

const annotationTemplates = {
  eta: DEFAULT_ANNOTATION_ETA,
  liquid: DEFAULT_ANNOTATION_LIQUID,
};

const DURABLE_LINK =
  "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=3";

const PDF_PATH = "/zotero/storage/RGRPDF24/paper.pdf";

const zoteroPrefAt = (dataDir: string) =>
  stubService<ZoteroPrefSnapshot>("ZoteroPrefSnapshot", {
    dataDir,
    baseAttachmentPath: null,
  });

function pausingFileSystem() {
  let pause: Effect.Effect<void> | undefined;
  const layer = Layer.effect(
    FileSystem.FileSystem,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      return FileSystem.FileSystem.of({
        ...fs,
        exists: (path) =>
          path === PDF_PATH ? Effect.succeed(true) : fs.exists(path),
        open: (path, options) =>
          Effect.map(fs.open(path, options), (file) => {
            const paused = pause;
            if (!paused || !path.endsWith(".tmp")) return file;
            pause = undefined;
            return {
              ...file,
              writeAll: (bytes: Uint8Array) =>
                Effect.andThen(file.writeAll(bytes), paused),
            };
          }),
      });
    }),
  ).pipe(Layer.provide(NodeFileSystem.layer));
  return {
    layer,
    arm: (paused: Effect.Effect<void>) => {
      pause = paused;
    },
  };
}

async function openFixture(
  mode: string,
  library: LibrarySourceKind = "file",
  language: keyof typeof annotationTemplates = "liquid",
) {
  const parent = join(
    await getWorkspaceRoot(import.meta.dirname),
    ".scratch/insert-tests",
  );
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(`${parent}/vault-`);
  const client = createClient(":memory:");
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(`
    insert into libraries (libraryID, type) values (1, 'user'), (2, 'group');
    insert into groups (groupID, libraryID, name) values (118, 2, 'Team');
    ${library === "file" ? "insert into settings (setting,key,value) values ('localAPI','serverID','SERVER000001');" : ""}
    insert into items (itemID,itemTypeID,dateAdded,dateModified,libraryID,key) values
      (1,1,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'RUGIER24'),
      (2,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'RGRPDF24'),
      (3,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',2,'RGRPDF24');
    insert into itemAttachments (itemID,parentItemID,linkMode,contentType,path) values
      (2,1,0,'application/pdf','storage:paper.pdf'),
      (3,null,0,'application/pdf','storage:paper.pdf');
    ${mode === "to-download" ? "update itemAttachments set syncState = 1;" : ""}
  `);
  const zoteroReads = inProcessReadsService(sharedClientOpener(client));
  const settings = {
    ...defaults,
    "attachment.folder-path": "Images",
  };
  const vault = new MemoryVault();
  const adapter = Object.assign(Object.create(FileSystemAdapter.prototype), {
    getFullPath: (path: string) => join(root, path),
    reconcileInternalFile: async (path: string) => {
      if (
        await readFile(join(root, path)).then(
          () => true,
          () => false,
        )
      )
        vault.add(path);
      else vault.remove(path);
    },
  }) as FileSystemAdapter;
  Object.assign(vault, { adapter });
  const fileManager = stubService<FileManagerSource>("FileManagerSource", {
    generateMarkdownLink: (file: TFile) => `[[${file.path}]]`,
  });
  const resolver = {
    resolve: vi.fn(
      async (_request: ExcerptRequest): Promise<ExcerptOutcome> => {
        if (mode === "throw") throw new Error("renderer failed");
        if (mode === "unavailable") return { kind: "unavailable" };
        return availableOutcome({
          bytes: redPng,
          format: PNG_FORMAT,
          provenance: "rendered",
          freshness: "checked",
        });
      },
    ),
  };
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  const render = vi.fn((data: object) =>
    facade.render("annotation", data, {
      source: annotationTemplates[language],
      language,
    }),
  );
  const reader = profileReader(settings);
  let profileFailure: ProfileOperationError | null = null;
  const zoteroPref = Effect.runSync(
    SubscriptionRef.make(zoteroPrefAt("/zotero")),
  );
  const pref = Layer.mock(ZoteroPref, {
    get: () => Effect.undefined,
    current: SubscriptionRef.get(zoteroPref),
    changes: SubscriptionRef.changes(zoteroPref),
  });
  const fileSystem = pausingFileSystem();
  const excerpts = layerExcerptPreparation.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerHost({ vault, fileManager }),
        layerVaultDiskOver(vault),
        fileSystem.layer,
        layerZoteroDownloads(() => "cancelled"),
        layerReaderRefusingLoads,
        pref,
        Layer.succeed(
          ExcerptImageService,
          stubService<ExcerptImageService["Service"]>("ExcerptImages", {
            resolve: (request) =>
              Effect.promise(() => resolver.resolve(request)),
          }),
        ),
      ),
    ),
  );
  let valid = true;
  const options: AnnotationInsertOptions = {
    annotation: card,
    source:
      library === "file"
        ? { kind: "zotero-local-api", serverID: "SERVER000001" }
        : {
            kind: "zotero-db",
            database: { userID: null, localUserKey: null, serverID: null },
            libraryID: 1,
            libraryRevision: null,
          },
    sourceScope: "/zotero",
    notePath: "Target.md",
    valid: () => valid,
  };
  const layer = Layer.mergeAll(
    Layer.succeed(
      LibrarySource,
      stubService<LibrarySource["Service"]>("LibrarySource", {
        active: library,
      }),
    ),
    Layer.mock(AnnotationRepository, {
      hold: () => Effect.succeed({ [Symbol.dispose]: () => {} }),
      read: (attachmentKey) =>
        Effect.succeed(
          attachmentKey === options.annotation.parentKey
            ? stubService<AnnotationList>("AnnotationList", {
                source: options.source,
                annotations: [options.annotation],
              })
            : null,
        ),
    }),
    Layer.mock(UseLedger, {
      record: () => Effect.succeed(stubService<Use>("Use", {})),
    }),
    excerpts,
    Layer.mock(ZoteroReads, {
      reads: zoteroReads.reads,
      snapshot: zoteroReads.snapshot,
    }),
    pref,
    Layer.mock(PluginSettings, { current: Effect.succeed(settings) }),
    Layer.mock(Profile, {
      profileOf: (file) =>
        profileFailure
          ? Effect.fail(profileFailure)
          : Effect.sync(() => reader.profileOf(file)),
    }),
    Layer.mock(NoteIndex, { getNotesByItemKey: () => Effect.succeed([]) }),
    Layer.mock(Template, {
      ...templatesReady(),
      renderProfileAnnotation: (data) =>
        Effect.try({ try: () => render(data), catch: templateFailure }),
      renderCitation: () => Effect.succeed(""),
    }),
  );
  if (mode === "write-failure")
    await writeFile(join(root, "Images"), "occupied");
  const imagePath = Effect.map(
    vaultExcerpt(
      { annotation: card, attachmentKey: card.parentKey, syncedPdfMd5: null },
      { settings, notePath: options.notePath },
    ),
    ({ plannedPath }) => plannedPath,
  ).pipe(Effect.provide(layerHost({ vault })));
  return {
    root,
    vault,
    imagePath,
    adapter,
    options,
    resolver,
    render,
    zoteroPref,
    pauseTemporaryWrite: fileSystem.arm,
    insert: () => prepareAnnotationInsert(options).pipe(Effect.provide(layer)),
    action: (
      commit: (text: string) => boolean,
      subject: "card" | "suggester" = "card",
    ) =>
      Effect.gen(function* () {
        const notes = yield* AnnotationNoteActions;
        return yield* Option.getOrThrow(notes.insert)({
          ...(subject === "card"
            ? {
                annotation: options.annotation,
                snapshot: {
                  source: options.source,
                  sourceScope: options.sourceScope,
                },
              }
            : {
                hit: {
                  key: options.annotation.key,
                  attachmentKey: options.annotation.parentKey,
                  itemKey: "RUGIER24",
                },
              }),
          notePath: options.notePath,
          target: {
            valid: options.valid,
            commit,
          },
        });
      }).pipe(
        Effect.provide(layerAnnotationNoteActions.pipe(Layer.provide(layer))),
      ),
    failProfile: (failure: ProfileOperationError) => {
      profileFailure = failure;
    },
    invalidate: () => {
      valid = false;
    },
    async close() {
      await zoteroReads[Symbol.asyncDispose]();
      client.sqlite.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const fixture = (...options: Parameters<typeof openFixture>) =>
  Effect.acquireRelease(
    Effect.promise(() => openFixture(...options)),
    (f) => Effect.promise(() => f.close()),
  );

function renderSource(
  f: Awaited<ReturnType<typeof openFixture>>,
  source: string,
): void {
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  f.render.mockImplementation((data) =>
    facade.render("annotation", data, { source, language: "liquid" }),
  );
}

const read = <A>(evaluate: () => Promise<A>) =>
  Effect.promise(() => evaluate());

it.effect.each(["success"] as const)(
  "renders the API-ahead card and embeds the saved excerpt (%s)",
  (mode) =>
    Effect.gen(function* () {
      const f = yield* fixture(mode);
      const text = yield* f.insert();
      const names = yield* read(() => readdir(join(f.root, "Images")));
      expect(names).toHaveLength(1);
      expect(text).toContain(`![[Images/${names[0]}]]`);
      expect(text).toContain(`Page [3](${DURABLE_LINK})`);
      expect(text).not.toContain("file://");
      const file = yield* read(() =>
        readFile(join(f.root, "Images", names[0]!)),
      );
      expect(file).toEqual(redPng);
      expect(
        f.resolver.resolve.mock.calls.map(([request]) => request.annotation),
      ).toEqual([card]);
    }).pipe(Effect.scoped),
);

it.effect.each([
  ["write-failure", "liquid", "not-saved"],
  ["write-failure", "eta", "not-saved"],
  ["unavailable", "liquid", "not-drawn"],
  ["throw", "liquid", "not-drawn"],
] as const)(
  "inserts nothing when the image that the text prints cannot be given (%s, %s)",
  ([mode, language, reason]) =>
    Effect.gen(function* () {
      const f = yield* fixture(mode, "file", language);
      const commit = vi.fn(() => true);

      const outcome = yield* f.action(commit);

      expect(outcome).toMatchObject({
        kind: "refused",
        error: {
          refusals: [
            {
              subject: { kind: "annotation", key: card.key, pageLabel: "3" },
              problem: { reason },
            },
          ],
        },
      });
      expect(commit).not.toHaveBeenCalled();
    }).pipe(Effect.scoped),
);

it.effect("inserts nothing when the user cancels the download of the PDF", () =>
  Effect.gen(function* () {
    const f = yield* fixture("to-download");
    const commit = vi.fn(() => true);

    const outcome = yield* f.action(commit);

    const error = ZoteroDownloadCancelled.make({});
    expect(outcome).toEqual({ kind: "refused", error });
    expect(
      insertOutcomeMessage(stubService<App>("App", {}), outcome),
    ).toMatchObject({ lines: [error.message] });
    expect(commit).not.toHaveBeenCalled();
    expect(f.resolver.resolve).not.toHaveBeenCalled();
  }).pipe(Effect.scoped),
);

it.effect(
  "keeps the order of a template that reverses the tags in place and prints the image",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      f.options.annotation = { ...card, tags: ["first", "second"] };
      f.render.mockImplementation((data) => {
        const { tags, imgLink } = data as {
          tags: { name: string }[];
          imgLink: () => string;
        };
        tags.reverse();
        return `${tags.map(({ name }) => name).join(" ")} ${imgLink()}`;
      });
      const text = yield* f.insert();
      expect(text).toMatch(/^second first \[\[Images\//);
    }).pipe(Effect.scoped),
);

it.effect("cancels between resolution and materialization", () =>
  Effect.gen(function* () {
    const f = yield* fixture("success");
    f.resolver.resolve.mockImplementation(async () => {
      f.invalidate();
      return availableOutcome({
        bytes: new Uint8Array([1]),
        format: PNG_FORMAT,
        provenance: "rendered",
        freshness: "checked",
      });
    });
    const insertResult = yield* f.insert();
    expect(insertResult).toBeNull();
    const readdirResult = yield* read(() => readdir(f.root));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "cancels when the Zotero data directory moves between resolution and materialization",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      const context = yield* Effect.context<never>();
      const runPromise = Effect.runPromiseWith(context);
      f.resolver.resolve.mockImplementation(async () => {
        await runPromise(
          SubscriptionRef.set(f.zoteroPref, zoteroPrefAt("/moved")),
        );
        return availableOutcome({
          bytes: new Uint8Array([1]),
          format: PNG_FORMAT,
          provenance: "rendered",
          freshness: "checked",
        });
      });
      const insertResult = yield* f.insert();
      expect(insertResult).toBeNull();
      const readdirResult = yield* read(() => readdir(f.root));
      expect(readdirResult).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "preserves text-only insertion without resolving or writing an image",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      f.options.annotation = {
        ...card,
        type: "highlight",
        text: "Captured <i>x<y</i> from the card",
        comment: "A <b>card</b>",
      };
      const text = yield* f.insert();
      expect(text).toContain("Captured _x&lt;y_ from the card");
      expect(text).toContain("A **card**");
      expect(f.render).toHaveBeenCalledTimes(1);
      expect(f.resolver.resolve).not.toHaveBeenCalled();
      const readdirResult = yield* read(() => readdir(f.root));
      expect(readdirResult).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect("draws no image that the annotation template does not print", () =>
  Effect.gen(function* () {
    const f = yield* fixture("success");
    f.render.mockImplementation(() => "Page only");
    const text = yield* f.insert();
    expect(text).toBe("Page only");
    expect(f.resolver.resolve).not.toHaveBeenCalled();
    const readdirResult = yield* read(() => readdir(f.root));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "preserves manual and automatic tags in the actual annotation template",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      f.options.annotation = {
        ...card,
        tags: ["review", "imported"],
        templateMetadata: {
          dateAdded: null,
          dateModified: null,
          authorName: null,
          isExternal: null,
          tags: [
            { name: "review", type: "manual" },
            { name: "imported", type: "auto" },
          ],
        },
      };
      renderSource(
        f,
        "{% for tag in zt.tags %}{{ tag.name }}={{ tag.type }};{% endfor %}",
      );
      const text = yield* f.insert();
      expect(text).toBe("review=manual;imported=auto;");
    }).pipe(Effect.scoped),
);

it.effect("gives the template the group ID of a group annotation", () =>
  Effect.gen(function* () {
    const f = yield* fixture("success");
    f.options.annotation = {
      ...card,
      key: "FDRFQ7C2g118",
      parentKey: "RGRPDF24g118",
    };
    renderSource(f, "{{ zt.groupID }}");
    const text = yield* f.insert();
    expect(text).toBe("118");
  }).pipe(Effect.scoped),
);

it.effect(
  "names the field that replaces a removed one, and inserts nothing",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      renderSource(f, "{{ zt.libraryID }}");
      const commit = vi.fn(() => true);
      const outcome = yield* f.action(commit);
      expect(commit).not.toHaveBeenCalled();
      expect(
        insertOutcomeMessage(stubService<App>("App", {}), outcome),
      ).toMatchObject({
        lines: [stringContaining("libraryID"), stringContaining("groupID")],
      });
    }).pipe(Effect.scoped),
);

it.effect("cancels during the temporary write when the target changes", () =>
  Effect.gen(function* () {
    const f = yield* fixture("success");
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    f.pauseTemporaryWrite(
      Effect.sync(() => started.resolve()).pipe(
        Effect.andThen(Effect.promise(() => release.promise)),
      ),
    );
    const pending = yield* f
      .insert()
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* read(() => started.promise).pipe(
      Effect.andThen(
        read(() => readdir(join(f.root, "Images"))).pipe(
          Effect.map((names) => names.every((name) => name.endsWith(".tmp"))),
        ),
      ),
      Effect.tap((temporary) =>
        Effect.sync(() => expect(temporary).toBe(true)),
      ),
      Effect.andThen(Effect.sync(() => f.invalidate())),
      Effect.ensuring(Effect.sync(() => release.resolve())),
    );
    const pendingResult = yield* Fiber.join(pending);
    expect(pendingResult).toBeNull();
    const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
    expect(readdirResult).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect("cancels during registration and preserves pre-existing assets", () =>
  Effect.gen(function* () {
    const f = yield* fixture("success");
    yield* f.insert();
    f.options.annotation = {
      ...card,
      position: { kind: "pdf-rects", pageIndex: 2, rects: [[1, 2, 30, 50]] },
    };
    const register = f.adapter.reconcileInternalFile.bind(f.adapter);
    vi.spyOn(f.adapter, "reconcileInternalFile").mockImplementationOnce(
      async (path) => {
        await register(path);
        f.invalidate();
      },
    );
    const insertResult = yield* f.insert();
    expect(insertResult).toBeNull();
    const readdirResult = yield* read(() => readdir(join(f.root, "Images")));
    expect(readdirResult).toHaveLength(1);
  }).pipe(Effect.scoped),
);

it.effect(
  "reads truthful metadata and reports a missing required fact only on access",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      f.render.mockImplementation((data) =>
        String(
          (data as { dateModified: Annotation["dateModified"] }).dateModified,
        ),
      );
      const missing = yield* Effect.flip(f.insert());
      expect(missing.message).toBe(
        "Annotation source did not supply dateModified",
      );
      f.options.annotation = {
        ...card,
        templateMetadata: {
          dateAdded: "2025-01-01T00:00:00Z",
          dateModified: "2026-09-20T01:02:03Z",
          authorName: "Known author",
          isExternal: true,
        },
      };
      const text = yield* f.insert();
      expect(text).toBe("2026-09-20T01:02:03Z");
    }).pipe(Effect.scoped),
);

it.effect(
  "fails with the Profile store's typed error when it cannot read the note's Profile",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      const failure = ProfileOperationError.make({
        message: "The Profile registry is not readable",
        cause: new Error("The Profile registry is not readable"),
      });
      f.failProfile(failure);
      const error = yield* Effect.flip(f.insert());
      expect(error).toBe(failure);
      expect(f.render).not.toHaveBeenCalled();
    }).pipe(Effect.scoped),
);

it.effect(
  "commits the rendered annotation and returns the shared insertion outcome",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      f.options.annotation = {
        ...card,
        type: "highlight",
        text: "Captured text",
      };
      let inserted = "";
      const outcome = yield* f.action((text) => {
        inserted = text;
        return true;
      });
      expect(outcome).toEqual({ kind: "inserted" });
      expect(inserted).toContain("Captured text");
    }).pipe(Effect.scoped),
);

it.effect("interrupted insertion commits no text and produces no outcome", () =>
  Effect.gen(function* () {
    const f = yield* fixture("success");
    const started = Promise.withResolvers<void>();
    f.pauseTemporaryWrite(
      Effect.sync(() => started.resolve()).pipe(Effect.andThen(Effect.never)),
    );
    const commit = vi.fn(() => true);
    const report = vi.fn<(outcome: unknown) => void>();
    const pending = yield* f.action(commit).pipe(
      Effect.tap((outcome) => Effect.sync(() => report(outcome))),
      Effect.forkChild({ startImmediately: true }),
    );
    yield* Effect.promise(() => started.promise);
    yield* Fiber.interrupt(pending);
    expect(commit).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
  }).pipe(Effect.scoped),
);

it.effect(
  "inserts nothing for an image annotation when the captured source cannot render",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success");
      f.options.sourceScope = "/previous-zotero";
      const commit = vi.fn(() => true);

      const outcome = yield* f.action(commit);

      expect(outcome).toEqual({ kind: "source-unavailable" });
      expect(commit).not.toHaveBeenCalled();
    }).pipe(Effect.scoped),
);

describe.each(["file", "web-api"] as const)(
  "annotation insert under the %s library source",
  (library) => {
    it.effect.each(["card"] as const)(
      "renders a text highlight through the annotation template (%s)",
      (subject) =>
        Effect.gen(function* () {
          const f = yield* fixture("success", library);
          f.options.annotation = {
            ...card,
            type: "highlight",
            text: "Highlighted claim about figures",
          };
          let inserted = "";
          const outcome = yield* f.action((text) => {
            inserted = text;
            return true;
          }, subject);
          expect(outcome).toEqual({ kind: "inserted" });
          expect(f.render).toHaveBeenCalledTimes(1);
          expect(inserted).toContain("Highlighted claim about figures");
          expect(inserted).toContain(`Page [3](${DURABLE_LINK})`);
          expect(f.resolver.resolve).not.toHaveBeenCalled();
        }).pipe(Effect.scoped),
    );
  },
);

it.effect(
  "inserts an image annotation of the online library only with the image that a computer saved in the vault",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture("success", "web-api");
      const commit = vi.fn(() => true);

      const refused = yield* f.action(commit);

      expect(refused).toMatchObject({
        kind: "refused",
        error: { refusals: [{ problem: { reason: "no-local-files" } }] },
      });
      expect(commit).not.toHaveBeenCalled();
      expect(f.resolver.resolve).not.toHaveBeenCalled();
      const files = yield* read(() => readdir(f.root));
      expect(files).toEqual([]);

      const image = yield* f.imagePath;
      f.vault.add(image);
      const inserted = yield* f.action(commit);

      expect(inserted).toEqual({ kind: "inserted" });
      expect(commit.mock.calls).toEqual([
        [expect.stringContaining(`![[${image}]]`), undefined],
      ]);
    }).pipe(Effect.scoped),
);
