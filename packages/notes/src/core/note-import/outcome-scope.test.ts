import type { ImporterFakes } from "#__fixtures__/note-import/importer.ts";
// @vitest-environment happy-dom
import { it } from "@effect/vitest";
import { Effect } from "effect";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { App, FileManager, TFile } from "obsidian";
import Turndown from "turndown";
import { expect, vi } from "vitest";

import { NodeExcerptImageFixture as ExcerptImageService } from "@zotlit/annotations/__fixtures__/excerpt-image/node-service.ts";
import { bluePng } from "@zotlit/annotations/__fixtures__/excerpt-image/png.ts";
import { ExcerptCacheWriteError } from "@zotlit/annotations/core/excerpt-image/error.ts";
import { PNG_FORMAT } from "@zotlit/annotations/core/excerpt-image/format.ts";
import type { ExcerptImage } from "@zotlit/annotations/core/excerpt-image/format.ts";
import type { ExcerptSummary } from "@zotlit/annotations/obsidian/excerpt-image/contract.ts";
import { ExcerptOutcomeScope } from "@zotlit/annotations/obsidian/excerpt-image/outcome-scope.ts";
import type { ExcerptEntry } from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { getNotesByKey } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import {
  DEFAULT_ANNOTATION_LIQUID as annotationTemplate,
  TemplateFacade,
} from "@zotlit/templates/facade";
import { grantJavaScriptTemplates } from "@zotlit/templates/javascript-consent";
import {
  inProcessReadsService,
  sharedClientOpener,
} from "@zotlit/zotero-reads/__fixtures__/in-process.ts";

import { hostAppParts } from "#__fixtures__/host-app.ts";
import { diskImageHost } from "#__fixtures__/note-import/disk-image-host.ts";
import { noteImporterOver } from "#__fixtures__/note-import/importer.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults } from "#__fixtures__/settings.ts";

const paragraph = `<p><img data-attachment-key="SNAP2345" data-annotation="${encodeURIComponent(
  JSON.stringify({
    attachmentURI: "http://zotero.org/users/local/LOCAL/items/RGRPDF24",
    annotationKey: "FDRFQ7C2",
  }),
)}"></p>`;
const childNoteHtml = `<div data-schema-version="9">${paragraph}<p>Keep this prose.</p></div>`;

async function setupFixture(
  options: { failWrites?: boolean; unreadablePdf?: boolean } = {},
) {
  await using stack = new AsyncDisposableStack();
  const parent = join(
    await getWorkspaceRoot(import.meta.dirname),
    ".scratch/outcome-scope-tests",
  );
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "run-"));
  stack.defer(() => rm(root, { recursive: true, force: true }));
  const vaultRoot = join(root, "vault");
  const dataDir = join(root, "zotero");
  await mkdir(vaultRoot);
  await mkdir(join(dataDir, "storage/SNAP2345"), { recursive: true });
  await writeFile(join(dataDir, "storage/SNAP2345/snapshot.png"), bluePng);

  const client = createClient(":memory:");
  stack.defer(() => client.sqlite.close());
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(`
    insert into libraries (libraryID,type) values (1,'user');
    insert into items (itemID,itemTypeID,dateAdded,dateModified,libraryID,key) values
      (1,1,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'RUGIER24'),
      (2,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'RGRPDF24'),
      (3,4,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'FDRFQ7C2'),
      (5,3,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'NTES2345'),
      (6,3,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'NTES3456'),
      (7,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'SNAP2345');
    insert into itemAttachments (itemID,parentItemID,linkMode,contentType,path) values
      (2,1,0,'application/pdf','storage:paper.pdf'),
      (7,5,0,'image/png','storage:snapshot.png');
    insert into itemAnnotations (itemID,parentItemID,type,color,pageLabel,position) values
      (3,2,3,'#ffd400','1','{"pageIndex":0,"rects":[[0,0,10,10]]}');
    insert into itemNotes (itemID,parentItemID,title,note) values
      (5,1,'Quoted once',''),
      (6,1,'Quoted twice','');
  `);
  const statement = client.sqlite.prepare(
    "update itemNotes set note=? where itemID=?",
  );
  statement.run(childNoteHtml, 5);
  statement.run(childNoteHtml, 6);

  const host = diskImageHost(vaultRoot);
  const app = stubService<App>("App", {
    ...hostAppParts(host.app),
    loadLocalStorage: () => null,
    saveLocalStorage: () => {},
    fileManager: stubService<FileManager>("FileManager", {
      generateMarkdownLink: (file: TFile) => `![[${file.path}]]`,
    }),
  });
  const settings = {
    ...defaults,
    "attachment.import": true,
    "attachment.folder-path": "Images",
    "note.default-profile": {
      ...defaults["note.default-profile"],
      bindings: {
        ...defaults["note.default-profile"].bindings,
        "note.import-folder": "Imported",
        "note.import-annotations-as-template": true,
      },
    },
  };
  const paths = { dataDir, baseAttachmentPath: null };

  const entries = new Map<string, ExcerptEntry>();
  const render = vi.fn(async (): Promise<ExcerptImage> => ({
    bytes: bluePng,
    format: PNG_FORMAT,
  }));
  const service = stack.use(
    new ExcerptImageService({
      cache: {
        get: async (key) => entries.get(key),
        put: (key, entry) =>
          Effect.try({
            try: () => {
              if (options.failWrites) throw new Error("store write failed");
              entries.set(key, entry);
            },
            catch: (cause) => ExcerptCacheWriteError.make({ cause }),
          }),
      },
      stamp: options.unreadablePdf
        ? async () => {
            throw new Error("PDF freshness unavailable");
          }
        : async () => ({ size: 100, mtimeMs: 10 }),
      render,
      read: async () => bluePng,
    }),
  );
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  const renderAnnotation = vi.fn((data: object) =>
    facade.render("annotation", data, {
      source: annotationTemplate,
      language: "liquid",
    }),
  );
  const scopes: (ExcerptOutcomeScope | undefined)[] = [];
  const fakes: ImporterFakes = {
    vault: host.app.vault,
    workspace: host.app.workspace,
    profile: profileReader(settings),
    noteIndex: {
      getImportedNoteByNoteKey: () => [],
      getNotesByItemKey: () => [],
    },
    template: {
      render: () => "",
      renderCitation: () => "",
      renderProfileAnnotation: renderAnnotation,
    },
    zoteroPref: paths,
    attachmentImport: {
      settings,
      fileManager: app.fileManager,
      basePath: vaultRoot,
    },
    excerptImages: {
      resolver: {
        operation: (options) => {
          scopes.push(options?.outcomes);
          return service.operation(options);
        },
        resolve: (request, signal) => service.resolve(request, signal),
      },
      fileManager: app.fileManager,
      metadataCache: app.metadataCache,
    },
  };
  const { reads } = await stack.use(
    inProcessReadsService(sharedClientOpener(client)),
  ).ready;
  const priorTurndown = Object.getOwnPropertyDescriptor(
    globalThis,
    "TurndownService",
  );
  Object.defineProperty(globalThis, "TurndownService", {
    value: Turndown,
    configurable: true,
  });
  stack.defer(() => {
    if (priorTurndown)
      Object.defineProperty(globalThis, "TurndownService", priorTurndown);
    else Reflect.deleteProperty(globalThis, "TurndownService");
  });
  const reports: ExcerptSummary[][] = [];
  const cleanup = stack.move();
  return {
    app,
    client,
    reads,
    settings,
    fakes,
    vaultRoot,
    render,
    renderAnnotation,
    scopes,
    reports,
    entries,
    notes: () =>
      host.vault
        .getMarkdownFiles()
        .map((file) => file.path)
        .sort(),
    imageNames: (folder = "Images") => readdir(join(vaultRoot, folder)),
    content: (path: string) => host.text(path),
    [Symbol.asyncDispose]: () => cleanup[Symbol.asyncDispose](),
  };
}

const fixture = Effect.fnUntraced(function* (
  options: Parameters<typeof setupFixture>[0] = {},
) {
  const f = yield* Effect.acquireDisposable(
    Effect.promise(() => setupFixture(options)),
  );
  const importer = yield* noteImporterOver(f.fakes);
  return {
    ...f,
    importNote: (
      noteKey: string,
      outcomes?: ExcerptOutcomeScope,
      folder = "Images",
    ) => {
      const report: ExcerptSummary[] = [];
      f.reports.push(report);
      f.settings["attachment.folder-path"] = folder;
      return importer.importNote(getNotesByKey(f.client, 1, [noteKey])[0]!, {
        reads: f.reads,
        settings: f.settings,
        outcomes,
        reportExcerpts: (summary) => report.push(summary),
      });
    },
  };
});

it.effect(
  "reuses one resolution across the notes of one initiating import batch",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ unreadablePdf: true });
      const outcomes = yield* Effect.acquireDisposable(
        Effect.sync(() => new ExcerptOutcomeScope()),
      );
      yield* f.importNote("NTES2345", outcomes);
      yield* f.importNote("NTES3456", outcomes, "Other images");
      expect(f.render).toHaveBeenCalledTimes(1);
      expect(f.entries.size).toBe(0);
      const imageNames = yield* Effect.promise(() => f.imageNames());
      expect(imageNames).toHaveLength(1);
      const [asset] = imageNames;
      const otherNames = yield* Effect.promise(() =>
        f.imageNames("Other images"),
      );
      expect(otherNames).toEqual(imageNames);
      const markdowns = f.notes().map((path) => f.content(path));
      expect(markdowns).toHaveLength(2);
      for (const markdown of markdowns) {
        expect(markdown).toContain("Keep this prose.");
        expect(markdown).not.toContain("SNAP2345-snapshot.png");
      }
      expect(markdowns.join("\n")).toContain(`![[Images/${asset}]]`);
      expect(markdowns.join("\n")).toContain(`![[Other images/${asset}]]`);
      const file = yield* Effect.promise(() =>
        readFile(join(f.vaultRoot, "Images", asset!)),
      );
      expect(file).toEqual(bluePng);
      expect(f.reports.map((report) => report.at(-1))).toEqual([
        { zotero: 0, unchecked: 1, unavailable: 0 },
        { zotero: 0, unchecked: 1, unavailable: 0 },
      ]);
      expect(outcomes.diagnostics).toMatchObject({
        hits: 1,
        retained: 1,
        consumers: 0,
        released: false,
      });
    }),
);

it.effect("reuses the bytes a store whose write failed never kept", () =>
  Effect.gen(function* () {
    const f = yield* fixture({ failWrites: true });
    const outcomes = yield* Effect.acquireDisposable(
      Effect.sync(() => new ExcerptOutcomeScope()),
    );
    yield* f.importNote("NTES2345", outcomes);
    yield* f.importNote("NTES3456", outcomes, "Other images");
    expect(f.notes()).toHaveLength(2);
    expect(f.entries.size).toBe(0);
    expect(f.render).toHaveBeenCalledTimes(1);
    for (const folder of ["Images", "Other images"]) {
      const imageNames = yield* Effect.promise(() => f.imageNames(folder));
      expect(imageNames).toHaveLength(1);
    }
  }),
);

it.effect(
  "keeps two simultaneous batches isolated and releases each batch's retention",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture({ unreadablePdf: true });
      yield* Effect.all([f.importNote("NTES2345"), f.importNote("NTES3456")], {
        concurrency: "unbounded",
      });
      expect(f.render).toHaveBeenCalledTimes(2);
      expect(f.scopes).toHaveLength(2);
      expect(f.scopes[0]).not.toBe(f.scopes[1]);
      for (const scope of f.scopes) {
        expect(scope?.diagnostics).toMatchObject({
          released: true,
          retained: 0,
          consumers: 0,
          hits: 0,
        });
      }
    }),
);

it.effect(
  "keeps a caller's batch scope open until the caller releases it",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      const outcomes = new ExcerptOutcomeScope();
      yield* f.importNote("NTES2345", outcomes);
      expect(f.scopes[0]).toBe(outcomes);
      expect(outcomes.diagnostics).toMatchObject({
        released: false,
        retained: 1,
      });
      yield* Effect.promise(() => outcomes[Symbol.asyncDispose]());
      expect(outcomes.diagnostics).toMatchObject({
        released: true,
        retained: 0,
      });
    }),
);
