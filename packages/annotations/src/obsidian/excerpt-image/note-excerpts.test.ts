import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createHash } from "node:crypto";

import type { Annotation } from "@zotlit/db";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import type { FileManagerSource } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { layerExcerptsWithoutFiles } from "./note-excerpts.ts";
import type { ExcerptPreparationReads } from "./preparation.ts";
import { ExcerptPreparation } from "./preparation.ts";

import { defaults } from "#__fixtures__/settings.ts";

const desktopImage = (annotationKey: string) => {
  const identity = createHash("sha256")
    .update(JSON.stringify(["zotero", 7, "RGRPDF24g7", `${annotationKey}g7`]))
    .digest("hex");
  return `zotlit-excerpt-${identity}-${"a".repeat(64)}.png`;
};

const imageAnnotation = (key: string) =>
  stubService<Annotation>("Annotation", {
    type: 3,
    key,
    indexedKey: `${key}g7`,
    parentKey: "RGRPDF24",
    groupID: 7,
    pageLabel: "3",
  });

const zotLit22Image = `zotlit-excerpt-${"2".repeat(64)}-${"a".repeat(64)}.png`;

function relativeLink(
  ...[file, sourcePath]: Parameters<FileManagerSource["generateMarkdownLink"]>
) {
  const folders = sourcePath.split("/").length - 1;
  return `[[${"../".repeat(folders)}${file.path}]]`;
}

it.effect(
  "keeps each excerpt image that the note names by its annotation, also while its file is not in the vault, and reports only the images that the note loses",
  () => {
    const embeds = {
      FDRFQ7C2: `![[../Images/${desktopImage("FDRFQ7C2")}]]`,
      MISSNG22: `![[../Images/${desktopImage("MISSNG22")}]]`,
      LEGACY22: "![[../Images/LEGACY22.png]]",
      LEGACY23: "![[../Images/LEGACY23.png]]",
    };
    const vault = new MemoryVault();
    vault.add(`Images/${desktopImage("FDRFQ7C2")}`);
    vault.add("Images/LEGACY22.png");
    const previousNote = vault.add(
      "Notes/Paper.md",
      [
        ...Object.values(embeds),
        `> [1](zotero://open/groups/7/items/RGRPDF24?annotation=HASHED22)\n> ![[${zotLit22Image}]]`,
      ].join("\n\n"),
    );
    return Effect.gen(function* () {
      const excerpts = yield* (yield* ExcerptPreparation).forNote({
        reads: stubService<ExcerptPreparationReads>("reads", {}),
        notePath: previousNote.path,
        settings: defaults,
        previousNote,
      });
      const linkOf = (key: string) =>
        excerpts.annotationImageLink(imageAnnotation(key))!;
      const kept = Object.keys(embeds).map(linkOf);
      const lost = ["HASHED22", "NEWXXX22"].map(linkOf);
      yield* excerpts.prepare;

      expect(kept.map((link) => `!${link()}`)).toEqual(Object.values(embeds));
      expect(lost.map((link) => link())).toEqual([
        expect.stringContaining("annotation=HASHED22"),
        expect.stringContaining("annotation=NEWXXX22"),
      ]);
      expect(excerpts.summary()).toEqual({
        zotero: 0,
        unchecked: 0,
        unavailable: 2,
      });
    }).pipe(
      Effect.provide(
        layerExcerptsWithoutFiles.pipe(
          Layer.provide(
            layerHost({
              vault,
              fileManager: Object.assign(new MemoryFileManager(), {
                generateMarkdownLink: relativeLink,
              }),
              metadataCache: Object.assign(new MemoryMetadataCache(), {
                getFirstLinkpathDest: (path: string) =>
                  vault.getFileByPath(path.replace("../", "")),
              }),
            }),
          ),
        ),
      ),
    );
  },
);
