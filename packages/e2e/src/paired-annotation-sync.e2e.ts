import { describe, expect, it } from "vitest";

import { obRun, obRunUntil } from "./obsidian-cli.ts";
import type { PairedWriteProbe } from "./page-paired-types.ts";
import {
  annotationKeys,
  rdp,
  registerPairedReaderSession,
  registerPdfUnchangedCase,
} from "./paired-reader-session.ts";
import {
  ATTACHMENT_ITEM,
  annotationColor,
  api,
  attachment,
  baseUrl,
  debuggerPort,
  effectPath,
  m,
  readAnnotationState,
  readerAnnotationColor,
  registerPairedRun,
  restoreWriteOutcomeProbe,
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
          sel: `${popup} [data-zt-verb="highlight"]`,
        });
        createdKey = await freshAnnotationKey(rdp, {
          item: ATTACHMENT_ITEM,
          before,
        });

        await pickCardColor(m.annot_view_color_green());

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

      it("shows an edit made in Zotero at once, or on return to Obsidian when ZotLit receives no updates", async () => {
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
      }, 120000);

      it("sends a comment that waits at a reload of the plugin, and sends no write two times", async () => {
        const color = "#a28ae5";
        const typed = "Typed just before the reload";
        const before = await readAnnotationState(api, serverID, createdKey);
        await holdWrite(vaultId!, {
          annotationKey: createdKey,
          color,
          at: "answer",
        });
        await writeReached(vaultId!);
        const saved = await annotationState(api, serverID, createdKey);
        expect(saved.color).toBe(color);

        await obRun(
          vaultId!,
          ({ app, zotlit }, { createdKey, typed }) => {
            const { annotationRepository, bridge } = zotlit.services;
            bridge.runSync(
              annotationRepository.editTextField("comment", createdKey, typed),
            );
            void app.plugins
              .disablePlugin("zotlit")
              .then(() => app.plugins.enablePlugin("zotlit"));
          },
          { createdKey, typed },
        );
        await expect
          .poll(() => readAnnotationState(api, serverID, createdKey), {
            timeout: 20_000,
          })
          .toMatchObject({ comment: typed });
        const after = await readAnnotationState(api, serverID, createdKey);
        expect(after).toEqual({
          ...before,
          comment: typed,
          version: saved.version + 1,
        });
        await expect
          .poll(() => visibleAnnotationColors(vaultId!, createdKey), {
            timeout: 20_000,
          })
          .toEqual({ card: color, mark: color });
      }, 120000);

      it("sends an edit after both panes close", async () => {
        const committed = "#2ea8e5";
        const savedLayout = await obRun(
          vaultId!,
          async ({ app }) => {
            return JSON.stringify(app.workspace.getLayout());
          },
          undefined,
        );
        try {
          await holdWrite(vaultId!, {
            annotationKey: createdKey,
            color: committed,
            at: "request",
          });
          await writeReached(vaultId!);
          await obRun(
            vaultId!,
            async ({ app, page: pageHelpers }) => {
              app.workspace
                .getLeavesOfType(pageHelpers.reader.viewType)
                .forEach((leaf) => leaf.detach());
              app.workspace.detachLeavesOfType("zotero-annotation-view");
              pageHelpers.scratch.__zotlitWriteOutcomeProbe!.release!();
            },
            undefined,
          );
          await expect
            .poll(() => annotationColor(api, serverID, createdKey), {
              timeout: 10_000,
            })
            .toBe(committed);
          expect(await writeOutcomeCalls(vaultId!)).toBe(1);
        } finally {
          await restoreWriteOutcomeProbe(vaultId!);
          await obRun(
            vaultId!,
            async ({ app }, { savedLayout }: { savedLayout: string }) => {
              await app.workspace.changeLayout(JSON.parse(savedLayout));
            },
            { savedLayout },
          );
        }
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

      registerPdfUnchangedCase();
    },
  );
});

async function zoteroAnnotation(key: string): Promise<unknown> {
  const reply = await zoteroFetch(api, `users/0/items/${key}`, {
    headers: { "Zotero-Server-ID": serverID },
  });
  return ((await reply.json()) as { data: unknown }).data;
}

async function annotationState(
  api: string,
  serverID: string,
  key: string,
): Promise<{ version: number; color: string | null }> {
  const reply = await zoteroFetch(api, `users/0/items/${key}`, {
    headers: { "Zotero-Server-ID": serverID },
  });
  expect(reply.status).toBe(200);
  const record = (await reply.json()) as {
    version: number;
    data: { annotationColor?: string };
  };
  return {
    version: record.version,
    color: record.data.annotationColor ?? null,
  };
}

async function holdWrite(
  vaultId: string,
  edit: {
    annotationKey: string;
    color: string;
    at: "request" | "answer";
  },
): Promise<void> {
  const outcome = await obRun(
    vaultId,
    async (
      { zotlit, page: pageHelpers },
      { effectPath, annotationKey, color, at },
    ) => {
      const { Effect } = require(effectPath) as Pick<
        typeof import("@zotlit/plugin-kernel/effect.ts"),
        "Effect"
      >;
      const services = zotlit.services;
      const api = services.zoteroLocalApi;
      const gate = Promise.withResolvers<void>();
      const probe: PairedWriteProbe = {
        api,
        authorizedSend: api.authorizedSend.bind(api),
        calls: 0,
        reached: false,
        release: gate.resolve,
      };
      pageHelpers.scratch.__zotlitWriteOutcomeProbe = probe;
      const hold = async () => {
        probe.reached = true;
        await gate.promise;
      };
      api.authorizedSend = (...args) =>
        Effect.promise(async () => {
          probe.calls += 1;
          if (at === "request") await hold();
          const reply = await services.bridge.runPromise(
            probe.authorizedSend(...args),
          );
          if (at === "answer") await hold();
          return reply;
        });
      const { kind } = await services.bridge.runPromise(
        services.annotationRepository.patchColor(annotationKey, color),
      );
      return kind;
    },
    { effectPath, ...edit },
  );
  expect(outcome).toBe("idle");
}

const writeReached = (vaultId: string) =>
  obRunUntil(
    vaultId,
    ({ page }) => page.scratch.__zotlitWriteOutcomeProbe!.reached,
    undefined,
    { what: "the write to reach the gate" },
  );

async function writeOutcomeCalls(vaultId: string): Promise<number> {
  return await obRun(
    vaultId,
    async ({ page: pageHelpers }) => {
      return pageHelpers.scratch.__zotlitWriteOutcomeProbe?.calls ?? -1;
    },
    undefined,
  );
}

function visibleAnnotationColors(
  vaultId: string,
  annotationKey: string,
): Promise<{ card: string | null; mark: string | null }> {
  return obRun(
    vaultId,
    async ({ app, page }, { annotationKey }: { annotationKey: string }) => {
      const card = app.workspace
        .getLeavesOfType("zotero-annotation-view")
        .map((leaf) =>
          leaf.view.containerEl.querySelector<HTMLElement>(
            `.zt-annot-card[data-zotero-annotation-key=${JSON.stringify(annotationKey)}]`,
          ),
        )
        .find(Boolean);
      const mark = app.workspace
        .getLeavesOfType(page.reader.viewType)
        .map((leaf) =>
          leaf.view.containerEl.querySelector<SVGGraphicsElement>(
            `.zt-pdf-annotation-mark[data-zotero-annotation-key=${JSON.stringify(annotationKey)}]`,
          ),
        )
        .find(Boolean);
      return {
        card: card?.getAttribute("data-annot-color") ?? null,
        mark: mark?.getAttribute("fill") ?? null,
      };
    },
    { annotationKey },
  );
}
