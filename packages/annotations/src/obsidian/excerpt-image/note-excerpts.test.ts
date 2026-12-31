import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createHash } from "node:crypto";
import { basename } from "node:path";

import type { Annotation } from "@zotlit/db";
import { MemoryFileManager } from "@zotlit/obsidian-kit/__fixtures__/obsidian-file-manager.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import type { FileManagerSource } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { layerExcerptsWithoutFiles } from "./note-excerpts.ts";
import type { ExcerptPreparationReads } from "./preparation.ts";
import { ExcerptPreparation, renderUntilNoDrafts } from "./preparation.ts";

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

/** Obsidian names a file alone only for the file object that the vault holds. */
const shortestLink =
  (vault: MemoryVault): FileManagerSource["generateMarkdownLink"] =>
  (file) =>
    `[[${vault.getFileByPath(file.path) === file ? basename(file.path) : file.path}]]`;

const prepareUpdate = Effect.fnUntraced(function* (
  {
    vault,
    previousNote,
    generateMarkdownLink = relativeLink,
  }: {
    vault: MemoryVault;
    previousNote: ReturnType<MemoryVault["add"]>;
    generateMarkdownLink?: FileManagerSource["generateMarkdownLink"];
  },
  annotationKeys: string[],
) {
  const host = layerHost({
    vault,
    fileManager: Object.assign(new MemoryFileManager(), {
      generateMarkdownLink,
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
      reads: stubService<ExcerptPreparationReads>("reads", {}),
      notePath: previousNote.path,
      settings: defaults,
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
    return { links, summary: excerpts.summary() };
  }).pipe(Effect.provide(layerExcerptsWithoutFiles.pipe(Layer.provide(host))));
});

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
      const kept = Object.keys(embeds);
      const { links, summary } = yield* prepareUpdate({ vault, previousNote }, [
        ...kept,
        "HASHED22",
        "NEWXXX22",
      ]);

      expect(links.slice(0, kept.length).map((link) => `!${link}`)).toEqual(
        Object.values(embeds),
      );
      expect(links.slice(kept.length)).toEqual([
        expect.stringContaining("annotation=HASHED22"),
        expect.stringContaining("annotation=NEWXXX22"),
      ]);
      expect(summary).toEqual({ zotero: 0, unchecked: 0, unavailable: 2 });
    });
  },
);

it.effect(
  "keeps the link target that the note has for an excerpt image, by its name or by its path",
  () => {
    const vault = new MemoryVault();
    vault.add("assets/BYNAME22.png");
    vault.add("assets/BYPATH22.png");
    const previousNote = vault.add(
      "Notes/Paper.md",
      "![[BYNAME22.png]]\n\nMy words on [[BYPATH22.png]].\n\n![[assets/BYPATH22.png]]",
    );
    return Effect.gen(function* () {
      const { links } = yield* prepareUpdate(
        { vault, previousNote, generateMarkdownLink: shortestLink(vault) },
        ["BYNAME22", "BYPATH22"],
      );

      expect(links).toEqual(["[[BYNAME22.png]]", "[[assets/BYPATH22.png]]"]);
    });
  },
);

it.effect(
  "replaces an excerpt image that the note links by a URL with the link to Zotero",
  () => {
    const vault = new MemoryVault();
    const previousNote = vault.add(
      "Notes/Paper.md",
      [
        "![CACHED22.png](file:///Users/me/Zotero/cache/library/CACHED22.png)",
        `![](https://example.com/${desktopImage("REMXTE22")})`,
      ].join("\n\n"),
    );
    return Effect.gen(function* () {
      const { links, summary } = yield* prepareUpdate({ vault, previousNote }, [
        "CACHED22",
        "REMXTE22",
      ]);

      expect(links).toEqual([
        expect.stringContaining("annotation=CACHED22"),
        expect.stringContaining("annotation=REMXTE22"),
      ]);
      expect(summary).toEqual({ zotero: 0, unchecked: 0, unavailable: 2 });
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
