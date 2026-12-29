import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, beforeAll } from "vitest";

import {
  verifyExcerptRendering,
  verifyZoteroExcerptParity,
} from "./excerpt-rendering.ts";
import { obRun, obRunUntil } from "./obsidian-cli.ts";
import {
  baseUrl,
  debuggerPort,
  environment,
  registerPairedRun,
  vaultId,
  restorePairedFixture,
} from "./paired-run-fixture.ts";
import { openZoteroRdp } from "./paired-zotero.ts";

describe.skipIf(!baseUrl)("Paired Run", () => {
  registerPairedRun();

  beforeAll(() => restorePairedFixture(), 120000);

  describe.skipIf(debuggerPort === null || debuggerPort === 0 || !vaultId)(
    "excerpt rendering with readers closed",
    () => {
      it("renders the deterministic matrix with Zotero open and no reader", async () => {
        using rdp = await openZoteroRdp(debuggerPort!);
        expect(await rdp.json<number>("Zotero.Reader._readers.length")).toBe(0);
        await verifyExcerptRendering(vaultId!);
        await verifyZoteroExcerptParity(vaultId!);
        expect(await rdp.json<number>("Zotero.Reader._readers.length")).toBe(0);
      }, 120000);

      it("gives a note a new image of a recolored drawing, and keeps the old image", async () => {
        const { vaultPath } = environment!;
        const INK_KEY = "TYY6Z6ZF";
        await using cleanup = new AsyncDisposableStack();
        const rdp = cleanup.use(await openZoteroRdp(debuggerPort!));
        const recolorInZotero = (color: string) =>
          rdp.json<string>(`(async () => {
            const item = Zotero.Items.getByLibraryAndKey(
              Zotero.Libraries.userLibraryID,
              ${JSON.stringify(INK_KEY)},
            );
            const before = item.annotationColor;
            item.annotationColor = ${JSON.stringify(color)};
            await item.saveTx();
            return JSON.stringify(before);
          })()`);
        const setLiveAnnotations = (live: boolean) =>
          obRun(
            vaultId!,
            ({ zotlit }, { live }) => {
              const { bridge, settings } = zotlit.services;
              const key = "note.import-annotations-as-template";
              const before = bridge.runSync(settings.current)[
                "note.default-profile"
              ].bindings[key];
              bridge.runSync(
                settings.update((current) => ({
                  "note.default-profile": {
                    ...current["note.default-profile"],
                    bindings: {
                      ...current["note.default-profile"].bindings,
                      [key]: live,
                    },
                  },
                })),
              );
              return before;
            },
            { live },
          );
        // Without reflink support, Auto does not read the write-ahead log of Zotero.
        const setReadMode = (mode: "auto" | "copy") =>
          obRunUntil(
            vaultId!,
            ({ zotlit }, { mode }) => {
              const { bridge, settings, zoteroReads } = zotlit.services;
              if (bridge.runSync(settings.current)["zotero.read-mode"] !== mode)
                bridge.runSync(settings.update({ "zotero.read-mode": mode }));
              const { activeReadMode } = bridge.runSync(zoteroReads.current);
              return mode === "auto" || activeReadMode === mode;
            },
            { mode },
            { what: `the Read Mode to be ${mode}` },
          );
        cleanup.defer(async () => {
          await setReadMode("auto");
        });
        await setReadMode("copy");
        const { path: notePath, images: seededImages } = await obRun(
          vaultId!,
          async ({ app, zotlit }) => {
            const { bridge, noteIndex } = zotlit.services;
            await bridge.runPromise(noteIndex.whenIndexed);
            return {
              path: bridge.runSync(
                noteIndex.getImportedNoteByNoteKey("NNNNAAAA"),
              )[0]!.path,
              images: app.vault
                .getFiles()
                .filter(({ name }) => name.startsWith("zotlit-excerpt-"))
                .map(({ path }) => path),
            };
          },
        );
        const seededNote = await readFile(join(vaultPath, notePath), "utf8");
        cleanup.defer(() =>
          obRun(
            vaultId!,
            async ({ app }, { notePath, seededNote, seededImages }) => {
              await app.vault.modify(
                app.vault.getFileByPath(notePath)!,
                seededNote,
              );
              for (const file of app.vault.getFiles())
                if (
                  file.name.startsWith("zotlit-excerpt-") &&
                  !seededImages.includes(file.path)
                )
                  await app.vault.delete(file);
            },
            { notePath, seededNote, seededImages },
          ),
        );
        const wasLive = await setLiveAnnotations(true);
        cleanup.defer(async () => {
          await setLiveAnnotations(wasLive);
        });

        const importedImages = async () => {
          expect(
            await obRun(
              vaultId!,
              ({ app, zotlit }, { notePath }) =>
                zotlit.services.batchImport.reimportNoteByKey(
                  "NNNNAAAA",
                  app.vault.getFileByPath(notePath)!,
                ),
              { notePath },
            ),
          ).toEqual({ outcome: "overwritten" });
          const note = await readFile(join(vaultPath, notePath), "utf8");
          const images = note
            .split("![[")
            .slice(1)
            .map((embed) => embed.split("]]", 1)[0]!)
            .filter((image) => image.includes("zotlit-excerpt-"));
          return new Map(
            await Promise.all(
              images.map(
                async (image) =>
                  [image, await readFile(join(vaultPath, image))] as const,
              ),
            ),
          );
        };
        const before = await importedImages();

        const changedColor = "#d12f2f";
        const seededColor = await recolorInZotero(changedColor);
        cleanup.defer(async () => {
          await recolorInZotero(seededColor);
        });
        await obRunUntil(
          vaultId!,
          async ({ zotlit }, { inkKey }) => {
            const { annotationRepository, bridge, zoteroReads } =
              zotlit.services;
            await bridge.runPromise(zoteroReads.refresh);
            const list = await bridge.runPromise(
              annotationRepository.refresh("RGRPDF24"),
            );
            return list!.annotations.find(({ key }) => key === inkKey)!.color;
          },
          { inkKey: INK_KEY },
          {
            ready: (color) => color === changedColor,
            what: "ZotLit to read the new color of the drawing",
          },
        );
        const after = await importedImages();

        const retired = [...before.keys()].filter((image) => !after.has(image));
        const created = [...after.keys()].filter((image) => !before.has(image));
        expect(retired).toHaveLength(1);
        expect(created).toHaveLength(1);
        expect(after.get(created[0]!)).not.toEqual(before.get(retired[0]!));
        for (const [image, bytes] of before)
          expect(await readFile(join(vaultPath, image))).toEqual(bytes);
      }, 120000);
    },
  );
});
