import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFile, stat, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, beforeAll } from "vitest";

import {
  verifyExcerptRendering,
  verifyZoteroExcerptParity,
} from "./excerpt-rendering.ts";
import { obRun } from "./obsidian-cli.ts";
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
            const busy = await Zotero.DB.valueQueryAsync(
              "PRAGMA wal_checkpoint(TRUNCATE)",
            );
            if (busy !== 0) throw new Error("The new color stayed in the Zotero WAL file");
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
        await obRun(vaultId!, async ({ zotlit }) => {
          const { bridge, zoteroReads } = zotlit.services;
          await bridge.runPromise(zoteroReads.refresh);
        });
        const after = await importedImages();

        const retired = [...before.keys()].filter((image) => !after.has(image));
        const created = [...after.keys()].filter((image) => !before.has(image));
        expect(retired).toHaveLength(1);
        expect(created).toHaveLength(1);
        expect(after.get(created[0]!)).not.toEqual(before.get(retired[0]!));
        for (const [image, bytes] of before)
          expect(await readFile(join(vaultPath, image))).toEqual(bytes);
      }, 120000);

      it("imports a note once Zotero has downloaded an image that it did not have", async () => {
        const IMAGE_KEY = "FRZN2345";
        const { vaultPath } = environment!;
        await using cleanup = new AsyncDisposableStack();
        const rdp = cleanup.use(await openZoteroRdp(debuggerPort!));
        const readZoteroAgain = async () => {
          await rdp.json(`(async () => {
            const busy = await Zotero.DB.valueQueryAsync(
              "PRAGMA wal_checkpoint(TRUNCATE)",
            );
            if (busy !== 0) throw new Error("The change stayed in the Zotero WAL file");
            return true;
          })()`);
          await obRun(vaultId!, ({ zotlit }) => {
            const { bridge, zoteroReads } = zotlit.services;
            return bridge.runPromise(zoteroReads.refresh);
          });
        };
        cleanup.defer(readZoteroAgain);
        const imageInZotero = `Zotero.Items.getByLibraryAndKey(
          Zotero.Libraries.userLibraryID,
          ${JSON.stringify(IMAGE_KEY)},
        )`;
        const zoteroFile = await rdp.json<string>(
          `${imageInZotero}.getFilePath()`,
        );
        const image = await readFile(zoteroFile);
        const imageMd5 = createHash("md5").update(image).digest("hex");
        const { atime, mtime } = await stat(zoteroFile);
        const notePath = await obRun(vaultId!, async ({ zotlit }) => {
          const { bridge, noteIndex } = zotlit.services;
          await bridge.runPromise(noteIndex.whenIndexed);
          return bridge.runSync(
            noteIndex.getImportedNoteByNoteKey("NNNNAAAA"),
          )[0]!.path;
        });
        const seededNote = await readFile(join(vaultPath, notePath), "utf8");

        const requests: (string | undefined)[] = [];
        const storage = createServer((request, response) => {
          requests.push(request.url);
          if (request.url === "/image") {
            response.writeHead(200, { "Content-Length": image.length });
            response.end(image);
            return;
          }
          response.writeHead(302, {
            Location: `http://127.0.0.1:${storagePort}/image`,
            "Zotero-File-Modification-Time": "1700000000000",
            "Zotero-File-MD5": imageMd5,
            "Zotero-File-Compressed": "No",
          });
          response.end();
        }).listen(0, "127.0.0.1");
        cleanup.defer(() => {
          storage.closeAllConnections();
          storage.close();
        });
        await once(storage, "listening");
        const { port: storagePort } = storage.address() as AddressInfo;

        const syncedFile = await rdp.json<Record<string, unknown>>(
          `(async () => {
            const [{ syncState, storageModTime, storageHash }] =
              await Zotero.DB.queryAsync(
                "SELECT * FROM itemAttachments WHERE itemID = ?",
                [${imageInZotero}.id],
              );
            return { syncState, storageModTime, storageHash };
          })()`,
        );
        cleanup.defer(async () => {
          await writeFile(zoteroFile, image);
          await utimes(zoteroFile, atime, mtime);
          await rdp.json(`(async () => {
            const item = ${imageInZotero};
            const { syncState, storageModTime, storageHash } =
              ${JSON.stringify(syncedFile)};
            await Zotero.DB.queryAsync(
              "UPDATE itemAttachments SET syncState = ?, storageModTime = ?, storageHash = ? WHERE itemID = ?",
              [syncState, storageModTime, storageHash, item.id],
            );
            await Zotero.DB.queryAsync(
              "DELETE FROM syncCache WHERE libraryID = ? AND key = ?",
              [item.libraryID, item.key],
            );
            await item.reload(["primaryData"], true);
            return true;
          })()`);
        });
        await rdp.json(`(async () => {
          const item = ${imageInZotero};
          await IOUtils.remove(${JSON.stringify(zoteroFile)});
          item.attachmentSyncState = "to_download";
          await item.saveTx({ skipAll: true });
          const { libraryID, key, version } = item;
          const data = { key, version, data: { md5: ${JSON.stringify(imageMd5)} } };
          await Zotero.DB.queryAsync(
            "INSERT INTO syncCache (libraryID, key, syncObjectTypeID, version, data) VALUES (?, ?, 3, ?, ?)",
            [libraryID, key, version, JSON.stringify(data)],
          );
          return true;
        })()`);

        const hadUser = await rdp.json<boolean>(
          "Boolean(Zotero.Users.getCurrentUserID())",
        );
        cleanup.defer(() =>
          rdp.json(`(async () => {
            Zotero.Prefs.clear("api.url");
            Zotero.Sync.Runner.apiKey = undefined;
            if (!${hadUser}) {
              await Zotero.DB.queryAsync(
                "DELETE FROM settings WHERE setting = 'account' AND key = 'userID'",
              );
              await Zotero.Users.init();
            }
            return true;
          })()`),
        );
        await rdp.json(`(async () => {
          Zotero.Prefs.set("api.url", "http://127.0.0.1:${storagePort}/");
          Zotero.Sync.Runner.apiKey = "fixture-key";
          if (!${hadUser}) await Zotero.Users.setCurrentUserID(1);
          return true;
        })()`);
        await readZoteroAgain();

        cleanup.defer(() =>
          obRun(
            vaultId!,
            ({ app }, { notePath, seededNote }) =>
              app.vault.modify(app.vault.getFileByPath(notePath)!, seededNote),
            { notePath, seededNote },
          ),
        );
        const imported = await obRun(
          vaultId!,
          ({ app, zotlit }, { notePath }) =>
            zotlit.services.batchImport.reimportNoteByKey(
              "NNNNAAAA",
              app.vault.getFileByPath(notePath)!,
            ),
          { notePath },
        );
        expect(imported).toEqual({ outcome: "overwritten" });
        expect(requests).toEqual([
          expect.stringContaining(`/items/${IMAGE_KEY}/file`),
          "/image",
        ]);
        expect(await readFile(zoteroFile)).toEqual(image);
        const savedImage = await obRun(
          vaultId!,
          ({ app }, imageName) =>
            app.vault.getFiles().find((file) => file.name === imageName)?.path,
          `${IMAGE_KEY}-snapshot.png`,
        );
        expect(await readFile(join(vaultPath, savedImage!))).toEqual(image);
      }, 120000);
    },
  );
});
