import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { createHash } from "node:crypto";

import type { Annotation } from "@zotlit/db";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import { MemoryMetadataCache } from "@zotlit/obsidian-kit/__fixtures__/obsidian-metadata-cache.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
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

it.effect(
  "keeps the excerpt images of the note that are in the vault, also one of ZotLit 2.1, and names the one that is not as unavailable",
  () => {
    const inVault = `Images/${desktopImage("FDRFQ7C2")}`;
    const notInVault = `Images/${desktopImage("MISSNG22")}`;
    const vault = new MemoryVault();
    const fromZotLit21 = "Images/LEGACY22.png";
    vault.add(inVault);
    vault.add(fromZotLit21);
    const previousNote = vault.add(
      "Paper.md",
      `![[${inVault}]]\n\n![[${notInVault}]]\n\n![[${fromZotLit21}]]\n`,
    );
    return Effect.gen(function* () {
      const excerpts = yield* (yield* ExcerptPreparation).forNote({
        reads: stubService<ExcerptPreparationReads>("reads", {}),
        notePath: previousNote.path,
        settings: defaults,
        previousNote,
      });
      const links = ["FDRFQ7C2", "MISSNG22", "LEGACY22"].map((key) =>
        excerpts.annotationImageLink(imageAnnotation(key))!,
      );
      yield* excerpts.prepare;

      const [kept, missing, legacy] = links.map((link) => link());
      expect(kept).toContain(inVault);
      expect(legacy).toContain(fromZotLit21);
      expect(missing).not.toContain("zotlit-excerpt-");
      expect(missing).toContain(
        "zotero://open/groups/7/items/RGRPDF24?annotation=MISSNG22",
      );
      expect(excerpts.summary()).toMatchObject({
        unavailable: 1,
        notRefreshed: 2,
      });
    }).pipe(
      Effect.provide(
        layerExcerptsWithoutFiles.pipe(
          Layer.provide(
            layerHost({
              vault,
              metadataCache: Object.assign(new MemoryMetadataCache(), {
                getFirstLinkpathDest: (path: string) =>
                  vault.getFileByPath(path),
              }),
            }),
          ),
        ),
      ),
    );
  },
);
