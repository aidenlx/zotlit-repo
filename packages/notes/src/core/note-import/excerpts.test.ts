import type { ImporterFakes } from "#__fixtures__/note-import/importer.ts";
import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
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
import { expect, vi } from "vitest";

import { availableOutcome } from "@zotlit/annotations/__fixtures__/excerpt-image/outcome.ts";
import {
  bluePng,
  redPng,
} from "@zotlit/annotations/__fixtures__/excerpt-image/png.ts";
import {
  imageNameOfZotLit22,
  SEED_SERVER_ID,
} from "@zotlit/annotations/__fixtures__/excerpt-image/zotlit-2-2.ts";
import { PNG_FORMAT } from "@zotlit/annotations/core/excerpt-image/format.ts";
import type {
  ExcerptOutcome,
  ExcerptRequest,
} from "@zotlit/annotations/obsidian/excerpt-image/service.ts";
import { getNotesByKey } from "@zotlit/db";
import { createFixtureSchema } from "@zotlit/db-testing";
import { createClient } from "@zotlit/db/__fixtures__/client";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { DownloadAnswer } from "@zotlit/plugin-services/__fixtures__/zotero-file-download.ts";
import { ZoteroFilesRefused } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import type { ZoteroFileRefusal } from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import { cannotFail } from "@zotlit/shared/cannot-fail";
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
import { childNote } from "#__fixtures__/note-import/child-note.ts";
import { diskImageHost } from "#__fixtures__/note-import/disk-image-host.ts";
import { noteImporterOver } from "#__fixtures__/note-import/importer.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults } from "#__fixtures__/settings.ts";

const paragraph = (key: string, image: string) => ({
  soleAnnotationKey: key,
  attachmentKey: image,
  html: `<p><img data-attachment-key="${image}" data-annotation="${encodeURIComponent(JSON.stringify({ attachmentURI: "http://zotero.org/users/local/LOCAL/items/RGRPDF24", annotationKey: key }))}"></p>`,
});
const html = childNote(
  paragraph("FDRFQ7C2", "SNAP2345"),
  paragraph("TYY6Z6ZF", "SNAP3456"),
  {
    html: `<p>Saved snapshot <img data-attachment-key="FRZN2345"></p>`,
    attachmentKey: "FRZN2345",
  },
  { html: "<p>Keep this prose.</p>" },
);

async function setupFixture(mode = "normal") {
  await using stack = new AsyncDisposableStack();
  const parent = join(
    await getWorkspaceRoot(import.meta.dirname),
    ".scratch/child-excerpt-tests",
  );
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, "run-"));
  stack.defer(() => rm(root, { recursive: true, force: true }));
  const vaultRoot = join(root, "vault");
  const dataDir = join(root, "zotero");
  await mkdir(vaultRoot);
  for (const key of ["FRZN2345", "SNAP2345", "SNAP3456"]) {
    await mkdir(join(dataDir, "storage", key), { recursive: true });
    await writeFile(join(dataDir, "storage", key, "snapshot.png"), redPng);
  }
  await mkdir(join(dataDir, "storage/RGRPDF24"), { recursive: true });
  await writeFile(join(dataDir, "storage/RGRPDF24/paper.pdf"), "");
  const client = createClient(":memory:");
  stack.defer(() => client.sqlite.close());
  createFixtureSchema(client.sqlite);
  client.sqlite.exec(`
    insert into libraries (libraryID,type) values (1,'user');
    insert into items (itemID,itemTypeID,dateAdded,dateModified,libraryID,key) values
      (1,1,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'RUGIER24'),
      (2,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'RGRPDF24'),
      (3,4,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'FDRFQ7C2'),
      (4,4,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'TYY6Z6ZF'),
      (5,3,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'NTES2345'),
      (6,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'FRZN2345'),
      (7,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'SNAP2345'),
      (8,2,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'SNAP3456');
    insert into itemAttachments (itemID,parentItemID,linkMode,contentType,path) values
      (2,1,0,'application/pdf','storage:paper.pdf'),
      (6,5,0,'image/png','storage:snapshot.png'),
      (7,5,0,'image/png','storage:snapshot.png'),
      (8,5,0,'image/png','storage:snapshot.png');
    insert into itemAnnotations (itemID,parentItemID,type,color,pageLabel,position) values
      (3,2,3,'#ffd400','1','{"pageIndex":0,"rects":[[0,0,10,10]]}'),
      (4,2,4,'#ff0000','1','{"pageIndex":0,"width":2,"paths":[[1,2,3,4]]}');
    insert into itemNotes (itemID,parentItemID,title,note) values (5,1,'Mixed','');
  `);
  client.sqlite.prepare("update itemNotes set note=? where itemID=5").run(html);
  const host = diskImageHost(vaultRoot);
  const trashed: string[] = [];
  const app = stubService<App>("App", {
    ...hostAppParts(host.app),
    loadLocalStorage: () => null,
    saveLocalStorage: () => {},
    fileManager: stubService<FileManager>("FileManager", {
      generateMarkdownLink: (file: TFile) => `[[${file.path}]]`,
      trashFile: async ({ path }) => {
        trashed.push(path);
        return true;
      },
    }),
  });
  const settings = {
    ...defaults,
    "attachment.zotero-images": "copy" as const,
    "attachment.folder-path": "Images",
    "note.default-profile": {
      ...defaults["note.default-profile"],
      bindings: {
        ...defaults["note.default-profile"].bindings,
        "note.import-folder": "Imported",
        "note.import-annotations-as-template": mode !== "frozen",
      },
    },
  };
  const paths = { dataDir, baseAttachmentPath: null };
  let outcome: ExcerptOutcome = availableOutcome({
    bytes: bluePng,
    format: PNG_FORMAT,
    provenance: "rendered",
    freshness: "checked",
  });
  let failing: string | undefined;
  let downloadAnswer: DownloadAnswer = () => undefined;
  const resolve = vi.fn(
    async (request: ExcerptRequest): Promise<ExcerptOutcome> => {
      if (request.annotation.type === failing)
        throw new Error("The renderer failed");
      return outcome;
    },
  );
  const facade = new TemplateFacade({ javascript: grantJavaScriptTemplates() });
  const render = (data: object) =>
    mode === "unused"
      ? "No image requested"
      : mode === "blank"
        ? " "
        : facade.render("annotation", data, {
            source: annotationTemplate,
            language: "liquid",
          });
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
      renderProfileAnnotation: render,
    },
    zoteroPref: paths,
    downloadAnswer: (key) => downloadAnswer(key),
    attachmentImport: {
      settings,
      fileManager: app.fileManager,
      basePath: vaultRoot,
    },
    excerptImages: {
      resolver: {
        operation: () => ({
          resolve,
          [Symbol.asyncDispose]: async () => {},
        }),
        resolve,
      },
      fileManager: app.fileManager,
      metadataCache: app.metadataCache,
    },
  };
  const { reads } = await stack.use(
    inProcessReadsService(sharedClientOpener(client)),
  ).ready;
  const cleanup = stack.move();
  return {
    app,
    host,
    vaultRoot,
    dataDir,
    trashed,
    client,
    fakes,
    reads,
    settings,
    resolve,
    setOutcome: (next: ExcerptOutcome) => {
      outcome = next;
    },
    failFor: (type: string | undefined) => {
      failing = type;
    },
    answerDownloads: (next: DownloadAnswer) => {
      downloadAnswer = next;
    },
    syncPdf: (md5: string) => {
      client.sqlite
        .prepare(
          "update itemAttachments set storageHash=?, storageModTime=1700000000000 where itemID=2",
        )
        .run(md5);
    },
    note: () => host.vault.getMarkdownFiles()[0],
    images: () => readdir(join(vaultRoot, "Images")).catch(() => []),
    [Symbol.asyncDispose]: () => cleanup[Symbol.asyncDispose](),
  };
}

const fixture = Effect.fnUntraced(function* (mode: string = "normal") {
  const f = yield* Effect.acquireDisposable(
    Effect.promise(() => setupFixture(mode)),
  );
  const importer = yield* noteImporterOver(f.fakes);
  return {
    ...f,
    import: (targetFile?: TFile, key = "NTES2345") =>
      importer.importNote(getNotesByKey(f.client, 1, [key])[0]!, {
        reads: f.reads,
        settings: f.settings,
        targetFile,
      }),
  };
});

const notDrawn = (key: string): ZoteroFileRefusal => ({
  subject: { kind: "annotation", key, pageLabel: "1" },
  problem: { reason: "not-drawn" },
});

const refusalsOf = <A, E, R>(write: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.flip(write), (error) =>
    Schema.is(ZoteroFilesRefused)(error)
      ? error.refusals
      : cannotFail("The import is refused", error),
  );

it.effect(
  "refreshes live image and ink versions while preserving frozen snapshots and old assets",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.import();
      const file = f.note()!;
      const original = yield* Effect.promise(() => f.app.vault.read(file));
      const names = yield* Effect.promise(() => f.images());
      expect(names).toHaveLength(3);
      expect(names).toContain("FRZN2345-snapshot.png");
      expect(original).toContain("Keep this prose.");
      for (const name of names)
        expect(original).toContain(`![[Images/${name}]]`);
      yield* Effect.promise(() => f.app.vault.create("Other.md", original));
      f.setOutcome(
        availableOutcome({
          bytes: redPng,
          format: PNG_FORMAT,
          provenance: "rendered",
          freshness: "checked",
        }),
      );
      f.syncPdf("1".repeat(32));
      yield* f.import(file);
      const updated = yield* Effect.promise(() => f.app.vault.read(file));
      expect(updated).not.toBe(original);
      expect(f.host.text("Other.md")).toBe(original);
      const images = yield* Effect.promise(() => f.images());
      expect(images).toHaveLength(5);
      for (const name of names) {
        const fileResult = yield* Effect.promise(() =>
          readFile(join(f.vaultRoot, "Images", name)),
        );
        expect(fileResult).toEqual(
          name === "FRZN2345-snapshot.png" ? redPng : bluePng,
        );
      }
      f.setOutcome({ kind: "unavailable" });
      f.syncPdf("2".repeat(32));
      const refusals = yield* refusalsOf(f.import(file));
      expect(refusals).toEqual([notDrawn("FDRFQ7C2"), notDrawn("TYY6Z6ZF")]);
      const readResult = yield* Effect.promise(() => f.app.vault.read(file));
      expect(readResult).toBe(updated);
    }),
);

it.effect(
  "writes no note when one live excerpt cannot be drawn, and replaces an image of ZotLit 2.2 only when it writes the note",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.client.sqlite.exec(SEED_SERVER_ID);
      const name = imageNameOfZotLit22({
        dataDir: f.dataDir,
        attachmentKey: "RGRPDF24",
        annotationKey: "FDRFQ7C2",
      });
      const old = `Images/${name}`;
      yield* Effect.promise(async () => {
        await mkdir(join(f.vaultRoot, "Images"));
        await writeFile(join(f.vaultRoot, old), bluePng);
      });
      f.host.vault.addFile(old, "");
      const link = `![[${old}]]`;
      const note = f.host.vault.createFile("Imported/Mixed.md", link);
      const other = f.host.vault.createFile("Other.md", link);
      for (const { path } of [note, other])
        f.host.metadataCache.resolvedLinks[path] = { [old]: 1 };

      f.failFor("ink");
      const refusals = yield* refusalsOf(f.import(note));

      expect(refusals).toEqual([notDrawn("TYY6Z6ZF")]);
      const names = yield* Effect.promise(() => f.images());
      expect(names).not.toContain("FRZN2345-snapshot.png");
      expect(f.host.text(note.path)).toBe(link);
      expect(f.host.text(other.path)).toBe(link);
      expect(f.trashed).toEqual([]);

      f.failFor(undefined);
      yield* f.import(note);

      const replaced = f.host.text(other.path)!;
      expect(replaced).not.toBe(link);
      expect(f.host.text(note.path)).toContain(replaced);
      expect(f.trashed).toEqual([old]);
    }),
);

it.effect(
  "ends the import of a note when the user cancels a download, and still imports the next note",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      f.client.sqlite.exec(`
        update itemAttachments set syncState = 1 where itemID in (2, 6);
        insert into items (itemID,itemTypeID,dateAdded,dateModified,libraryID,key) values
          (9,3,'2025-01-01 00:00:00','2025-01-01 00:00:00',1,'NEXT2345');
        insert into itemNotes (itemID,parentItemID,title,note) values
          (9,1,'Next','${childNote({ html: "<p>The next note.</p>" })}');
      `);
      const asked: string[] = [];
      f.answerDownloads((key) => {
        asked.push(key);
        return "cancelled";
      });

      const error = yield* Effect.flip(f.import());

      expect(error).toMatchObject({ _tag: "ZoteroDownloadCancelled" });
      expect(asked).toEqual(["RGRPDF24"]);
      expect(f.resolve).not.toHaveBeenCalled();
      expect(f.note()).toBeUndefined();
      const none = yield* Effect.promise(() => f.images());
      expect(none).toEqual([]);

      yield* f.import(undefined, "NEXT2345");
      const next = yield* Effect.promise(() => f.app.vault.read(f.note()!));
      expect(next).toContain("The next note.");
    }),
);

const live = [
  "![[Images/SNAP2345-snapshot.png]]",
  "![[Images/SNAP3456-snapshot.png]]",
];
it.effect.each([
  { mode: "unused", contains: ["No image requested"] },
  { mode: "blank", contains: live },
  { mode: "frozen", contains: live },
  { mode: "missing", contains: live },
])("preserves parser and image outcomes ($mode)", ({ mode, contains }) =>
  Effect.gen(function* () {
    const f = yield* fixture(mode);
    if (mode === "missing") f.client.sqlite.exec("delete from itemAnnotations");
    yield* f.import();
    const content = yield* Effect.promise(() => f.app.vault.read(f.note()!));
    expect(content).toContain("Keep this prose.");
    for (const text of contains) expect(content).toContain(text);
    expect(f.resolve).not.toHaveBeenCalled();
  }),
);
