import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { basename } from "node:path";

import type { Annotation, Attachment, AttachmentFile } from "@zotlit/db";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import type { FileManagerSource } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { Md5 } from "@zotlit/plugin-services/worker/attachment-file/source.ts";

import { excerptAssetIdentity } from "./contract.ts";
import { excerptKey } from "./key.ts";
import { layerExcerptsWithoutFiles } from "./note-excerpts.ts";
import type { ExcerptPreparationReads } from "./preparation.ts";
import { ExcerptPreparation, renderUntilNoDrafts } from "./preparation.ts";
import { annotationRecordOf } from "./request.ts";

import { defaults } from "#__fixtures__/settings.ts";

const PDF_MD5 = "0123456789abcdef0123456789abcdef" as Md5;
const PDF_FILE: AttachmentFile = {
  md5: PDF_MD5,
  mtime: 1_700_000_000_000,
  size: null,
};

const pdf = stubService<Attachment>("Attachment", {
  itemID: 2,
  key: "RGRPDF24",
  indexedKey: "RGRPDF24g7",
  libraryID: 3,
  groupID: 7,
  contentType: "application/pdf",
});

const imageAnnotation = (key: string) =>
  stubService<Annotation>("Annotation", {
    type: 3,
    key,
    indexedKey: `${key}g7`,
    parentKey: pdf.key,
    parentItemID: pdf.itemID,
    libraryID: pdf.libraryID,
    groupID: pdf.groupID,
    color: "#ffd400",
    text: null,
    comment: null,
    authorName: null,
    tags: [],
    sortIndex: "00002|000000|00000",
    pageLabel: "3",
    position: { pageIndex: 2, rects: [[0, 0, 10, 10]] },
    version: 1,
  });

const reads = stubService<ExcerptPreparationReads>("reads", {
  AttachmentsByKeys: (() =>
    Effect.succeed([pdf])) as ExcerptPreparationReads["AttachmentsByKeys"],
  AttachmentFile: (() =>
    Effect.succeed(PDF_FILE)) as ExcerptPreparationReads["AttachmentFile"],
});

function desktopImageName(annotationKey: string) {
  const annotation = annotationRecordOf(imageAnnotation(annotationKey), pdf, {
    kind: "pdf-rects",
    pageIndex: 2,
    rects: [[0, 0, 10, 10]],
  });
  const attachmentKey = pdf.indexedKey;
  const identity = excerptAssetIdentity(attachmentKey, annotation.key);
  const key = excerptKey({ attachmentKey, annotation, syncedPdfMd5: PDF_MD5 });
  return `zotlit-excerpt-${identity}-${key}.webp`;
}

function relativeLink(
  ...[file, sourcePath]: Parameters<FileManagerSource["generateMarkdownLink"]>
) {
  const folders = sourcePath.split("/").length - 1;
  return `[[${"../".repeat(folders)}${file.path}]]`;
}

const prepareUpdate = Effect.fnUntraced(function* (
  {
    vault,
    note = "",
    settings = defaults,
  }: { vault: MemoryVault; note?: string; settings?: typeof defaults },
  annotationKeys: string[],
) {
  const previousNote = vault.add("Notes/Paper.md", note);
  vault.attachmentFolderPath = "Images";
  const host = layerHost({
    vault,
    fileManager: Object.assign(new MemoryFileManager(), {
      generateMarkdownLink: relativeLink,
    }),
    metadataCache: Object.assign(new MemoryMetadataCache(), {
      getFirstLinkpathDest: (path: string) =>
        vault.getFileByPath(path.replace("../", "")) ??
        [...vault.files.values()].find(
          (file) => basename(file.path) === path,
        ) ??
        null,
    }),
  });
  return yield* Effect.gen(function* () {
    const excerpts = yield* (yield* ExcerptPreparation).forNote({
      reads,
      notePath: previousNote.path,
      settings,
      previousNote,
    });
    const links = yield* renderUntilNoDrafts(
      excerpts,
      Effect.sync(() =>
        annotationKeys.map((key) =>
          excerpts.annotationImageLink(imageAnnotation(key))!(),
        ),
      ),
    );
    return {
      links,
      refused: excerpts
        .refusals()
        .map(({ subject, problem }) => [subject.key, problem.reason]),
    };
  }).pipe(Effect.provide(layerExcerptsWithoutFiles.pipe(Layer.provide(host))));
});

it.effect("links the image that a computer saved in the vault", () => {
  const vault = new MemoryVault();
  vault.add(`Images/${desktopImageName("FDRFQ7C2")}`);
  return Effect.gen(function* () {
    const update = yield* prepareUpdate({ vault }, ["FDRFQ7C2"]);

    expect(update).toEqual({
      links: [`[[../Images/${desktopImageName("FDRFQ7C2")}]]`],
      refused: [],
    });
  });
});

it.effect(
  "keeps the link target that the note has for an excerpt image, by its name or by its path",
  () => {
    const vault = new MemoryVault();
    const [byName, byPath, notSynced] = [
      "BYNAME22",
      "BYPATH22",
      "MISSNG22",
    ].map(desktopImageName);
    vault.add(`Images/${byName}`);
    vault.add(`Images/${byPath}`);
    const note = `![[${byName}]]\n\nMy words on [[${byPath}]].\n\n![[Images/${byPath}]]\n\n![[${notSynced}]]`;
    return Effect.gen(function* () {
      const update = yield* prepareUpdate({ vault, note }, [
        "BYNAME22",
        "BYPATH22",
        "MISSNG22",
      ]);

      expect(update).toEqual({
        links: [`[[${byName}]]`, `[[Images/${byPath}]]`, `[[${notSynced}]]`],
        refused: [],
      });
    });
  },
);

it.effect(
  "refuses an image that the vault does not have, and one that is not drawn from the annotation as it is now",
  () => {
    const vault = new MemoryVault();
    const image = desktopImageName("CHANGE22");
    const outdated = `${image.slice(0, -"0.webp".length)}x.webp`;
    vault.add(`Images/${outdated}`);
    vault.add("Images/LEGACY22.png");
    const note = [
      `![[${outdated}]]`,
      "![[LEGACY22.png]]",
      "![CACHED22.png](file:///Users/me/Zotero/cache/library/CACHED22.png)",
      `![](https://example.com/${desktopImageName("REMXTE22")})`,
    ].join("\n\n");
    return Effect.gen(function* () {
      const keys = ["NEWXXX22", "CHANGE22", "LEGACY22", "CACHED22", "REMXTE22"];
      const { refused } = yield* prepareUpdate({ vault, note }, keys);

      expect(refused).toEqual(
        keys.map((key) => [`${key}g7`, "no-local-files"]),
      );
    });
  },
);

it.effect(
  "refuses each image when images are links to the files of Zotero",
  () => {
    const vault = new MemoryVault();
    vault.add(`Images/${desktopImageName("FDRFQ7C2")}`);
    return Effect.gen(function* () {
      const { refused } = yield* prepareUpdate(
        {
          vault,
          settings: { ...defaults, "attachment.zotero-images": "link" },
        },
        ["FDRFQ7C2"],
      );

      expect(refused).toEqual([["FDRFQ7C2g7", "no-local-files"]]);
    });
  },
);

it.effect(
  "renders again when the template fails on a link whose image is not ready",
  () =>
    Effect.gen(function* () {
      let ready = false;
      const text = yield* renderUntilNoDrafts(
        {
          hasDraft: () => !ready,
          prepare: Effect.sync(() => {
            ready = true;
          }),
        },
        Effect.suspend(() =>
          ready ? Effect.succeed("![[image.webp]]") : Effect.fail("no image"),
        ),
      );
      expect(text).toBe("![[image.webp]]");
    }),
);
