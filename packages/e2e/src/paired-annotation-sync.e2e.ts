import { describe, expect, it } from "vitest";

import { obRun, obRunUntil } from "./obsidian-cli.ts";
import {
  annotationKeys,
  rdp,
  expectPdfUnchanged,
  registerPairedReaderSession,
} from "./paired-reader-session.ts";
import {
  ATTACHMENT_ITEM,
  annotationColor,
  api,
  attachment,
  baseUrl,
  debuggerPort,
  m,
  readerAnnotationColor,
  registerPairedRun,
  serverID,
  vaultId,
} from "./paired-run-fixture.ts";
import {
  clickAuthorizationDialog,
  denyAnyAuthorizationDialog,
  dismissAuthorizationDialog,
  freshAnnotationKey,
  resetAuthorizations,
  restorePrompt,
  waitForAuthorizationDialog,
  zoteroFetch,
} from "./paired-zotero.ts";
import type { Loc } from "./walk/locator.ts";
import * as walk from "./walk/walk.ts";
import { zoteroClick } from "./walk/zotero.ts";
import { reloadWindow } from "./window-reload.ts";

describe.skipIf(!baseUrl)("Paired Run", () => {
  registerPairedRun();

  describe.skipIf(debuggerPort === null || debuggerPort === 0 || !vaultId)(
    "ZotLit and Zotero on one Fixture",
    () => {
      registerPairedReaderSession();

      let createdKey = "";
      const card = () =>
        `.zt-annot-card[data-zotero-annotation-key="${createdKey}"]`;
      const pickCardColor = async (name: string) => {
        await walk.click(vaultId!, {
          within: card(),
          role: "button",
          name: m.annot_view_card_color(),
        });
        await obRun(
          vaultId!,
          async ({ page }, { name }) => {
            (await page.menu("the color menu")).press(name);
          },
          { name },
        );
      };

      it("sends an annotation made and edited in Obsidian to Zotero", async () => {
        const before = await annotationKeys();
        const popup = ".zt-pdf-mark-popup";
        const word: Loc = {
          sel: '.page[data-page-number="1"] .textLayer span',
          text: "Editorial",
          any: true,
        };
        const addTag = async (name: string) => {
          await walk.type(vaultId!, name);
          await walk.press(vaultId!, "Enter");
        };
        await walk.raiseMainWindow(vaultId!);

        await walk.doubleClick(vaultId!, word);
        await walk.click(vaultId!, {
          sel: '[data-zpr-part="selection-highlight"]',
        });
        createdKey = await freshAnnotationKey(rdp, {
          item: ATTACHMENT_ITEM,
          before,
        });

        await walk.click(vaultId!, {
          within: '[data-zpr-part="selection-all-colors"]',
          role: "radio",
          name: m.annot_view_color_green(),
        });

        await walk.click(vaultId!, {
          within: card(),
          role: "button",
          name: m.annot_view_card_add_tags(),
        });
        await addTag("figures, first");
        await addTag("to read");
        await walk.click(vaultId!, {
          within: card(),
          role: "button",
          name: m.annot_view_card_edit_tags(),
        });

        await walk.click(vaultId!, word);
        const popupTags: Loc = {
          within: popup,
          role: "button",
          name: m.annot_view_card_edit_tags(),
        };
        await walk.click(vaultId!, popupTags);
        await walk.click(vaultId!, {
          within: popup,
          role: "button",
          name: m.annot_view_card_tag_remove({ name: "to read" }),
        });
        await addTag("from the page");
        await walk.click(vaultId!, popupTags);

        await using cleanup = new AsyncDisposableStack();
        cleanup.defer(() =>
          obRun(vaultId!, ({ app }) => {
            app.workspace.detachLeavesOfType("zotero-annotation-view");
            app.commands.executeCommandById("zotlit:open-annot-view");
            app.commands.executeCommandById(
              "zotlit:annot-view-follow-active-tab",
            );
          }),
        );
        await walk.command(vaultId!, "zotlit:annot-view-pin-current-item");
        await obRun(vaultId!, ({ app }) => {
          app.workspace.moveLeafToPopout(
            app.workspace.getLeavesOfType("zotero-annotation-view")[0]!,
          );
        });
        await walk.click(vaultId!, { sel: card(), any: true });
        await walk.click(vaultId!, {
          within: card(),
          role: "textbox",
          name: m.annot_view_card_comment_label(),
        });
        await walk.type(vaultId!, "Read this first");
        await walk.press(vaultId!, "Mod+Enter");

        await expect
          .poll(() => zoteroAnnotation(createdKey), { timeout: 20_000 })
          .toMatchObject({
            parentItem: attachment.key,
            annotationType: "highlight",
            annotationText: "Editorial",
            annotationColor: "#5fb236",
            annotationComment: "Read this first",
            tags: [{ tag: "figures, first" }, { tag: "from the page" }],
          });
        await expect
          .poll(() => readerAnnotationColor(rdp, createdKey, "#5fb236"), {
            timeout: 10_000,
          })
          .toBe(true);
      }, 120000);

      it("shows an edit made in Zotero at once, or on return to Obsidian when ZotLit receives no updates, and asks which comment to keep when the user leaves the field", async () => {
        const commentInZotero = (comment: string) =>
          rdp.json(`(async () => {
            const item = Zotero.Items.getByLibraryAndKey(
              Zotero.Libraries.userLibraryID,
              ${JSON.stringify(createdKey)},
            );
            item.annotationComment = ${JSON.stringify(comment)};
            await item.saveTx();
            return "true";
          })()`);
        const cardShows = (comment: string) =>
          walk.sees(
            vaultId!,
            { within: card(), textIncludes: comment, any: true },
            20_000,
          );
        const receiveUpdates = (on: boolean) =>
          obRun(
            vaultId!,
            ({ zotlit }, { on }) => {
              const { bridge, settings } = zotlit.services;
              bridge.runSync(
                settings.update({
                  "server.live-update": on,
                  "zotero.auto-refresh": on,
                }),
              );
            },
            { on },
          );

        await commentInZotero("Edited in Zotero");
        await cardShows("Edited in Zotero");

        await using cleanup = new AsyncDisposableStack();
        cleanup.defer(() => receiveUpdates(true));
        await receiveUpdates(false);
        await zoteroClick(vaultId!, {
          sel: ".textLayer span",
          text: "Editorial",
          any: true,
        });
        await commentInZotero("Edited while ZotLit receives no updates");
        await walk.raiseMainWindow(vaultId!);
        await cardShows("Edited while ZotLit receives no updates");

        await walk.click(vaultId!, {
          within: card(),
          role: "textbox",
          name: m.annot_view_card_comment_label(),
        });
        await commentInZotero("Changed in Zotero");
        await walk.press(vaultId!, "Mod+a");
        await walk.type(vaultId!, "Typed in Obsidian");
        await obRunUntil(
          vaultId!,
          ({ zotlit }, { key }) => {
            const { annotationRepository, bridge } = zotlit.services;
            return bridge.runSync(
              annotationRepository.textDraftFor("comment", key),
            )?.state.kind;
          },
          { key: createdKey },
          {
            ready: (kind) => kind === "conflict",
            what: "the two comments to conflict while the user is in the field",
          },
        );
        await walk.click(vaultId!, {
          sel: '.page[data-page-number="1"] .textLayer span',
          text: "Ten Simple Rules for Better Figures",
          any: true,
        });
        await walk.click(vaultId!, {
          within: card(),
          role: "button",
          name: m.annot_view_conflict_use_comment(),
        });
        await expect
          .poll(() => zoteroAnnotation(createdKey), { timeout: 20_000 })
          .toMatchObject({ annotationComment: "Typed in Obsidian" });
      }, 120000);

      it("lets the user turn on editing from the settings, and keeps the permission over a reload", async () => {
        const allowEditing = () =>
          walk.click(vaultId!, {
            role: "button",
            name: m.settings_zotero_editing_enable(),
          });
        const editing = () =>
          obRun(vaultId!, async ({ zotlit }) => {
            const { annotationRepository, bridge } = zotlit.services;
            await bridge.runPromise(annotationRepository.probe);
            return bridge.runSync(annotationRepository.capability).kind;
          });
        await using cleanup = new AsyncDisposableStack();
        cleanup.defer(async () => {
          await denyAnyAuthorizationDialog(rdp);
        });
        await restorePrompt(rdp);
        await resetAuthorizations(rdp);
        await obRun(vaultId!, async ({ app, zotlit }) => {
          const { bridge, zoteroLocalApi } = zotlit.services;
          await bridge.runPromise(zoteroLocalApi.forgetAuthorization);
          app.setting.open();
          app.setting.openTabById("zotlit");
        });
        cleanup.defer(() =>
          obRun(vaultId!, ({ app }) => {
            app.setting.close();
          }),
        );
        await walk.click(vaultId!, {
          role: "link",
          textIncludes: m.settings_page_zotero_desc(),
        });

        await allowEditing();
        expect(await waitForAuthorizationDialog(rdp)).toBe(true);
        if ((await dismissAuthorizationDialog(rdp)) === "always-allow")
          await walk.click(vaultId!, {
            role: "button",
            name: m.modal_zotero_editing_confirm_cancel(),
          });
        await expect
          .poll(editing, { timeout: 10_000 })
          .toBe("authorization-required");

        await allowEditing();
        expect(await waitForAuthorizationDialog(rdp)).toBe(true);
        await clickAuthorizationDialog(rdp, "always-allow");
        await walk.click(vaultId!, {
          role: "button",
          name: m.modal_zotero_editing_confirm_action(),
        });
        await expect.poll(editing, { timeout: 10_000 }).toBe("writable");

        await reloadWindow(vaultId!);
        await walk.sees(vaultId!, { sel: card(), any: true }, 20_000);
        await pickCardColor(m.annot_view_color_red());
        await expect
          .poll(() => annotationColor(api, serverID, createdKey), {
            timeout: 20_000,
          })
          .toBe("#ff6666");
      }, 120000);

      it("leaves the Attachment's PDF byte-identical", expectPdfUnchanged);
    },
  );
});

async function zoteroAnnotation(key: string): Promise<unknown> {
  const reply = await zoteroFetch(api, `users/0/items/${key}`, {
    headers: { "Zotero-Server-ID": serverID },
  });
  return ((await reply.json()) as { data: unknown }).data;
}
