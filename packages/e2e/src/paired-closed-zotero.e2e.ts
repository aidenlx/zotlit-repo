import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { obRun, obRunUntil } from "./obsidian-cli.ts";
import {
  api,
  attachment,
  attachmentPath,
  ATTACHMENT_ITEM,
  authorizationFixture,
  baseUrl,
  debuggerPort,
  prepareAuthorizationFixture,
  registerPairedRun,
  restorePairedFixture,
  serverID,
  vaultId,
} from "./paired-run-fixture.ts";
import {
  heldAnnotationKeys,
  openZoteroRdp,
  quitZotero,
  storedAnnotation,
} from "./paired-zotero.ts";
import {
  armToolOnFirstPage,
  openPdfWithAnnotationView,
  raiseWindow,
} from "./reader-gestures.ts";
import * as walk from "./walk/walk.ts";

const CLEAR = [150, 250] as const;
const COMMENT = "Read again before Zotero opens";

describe.skipIf(!baseUrl)("Paired Run", () => {
  registerPairedRun();

  describe.skipIf(debuggerPort === null || debuggerPort === 0 || !vaultId)(
    "a mark made without Zotero",
    () => {
      let cleanup: AsyncDisposableStack;
      beforeAll(async () => {
        cleanup = new AsyncDisposableStack();
        await prepareAuthorizationFixture();
        await openPdfWithAnnotationView(vaultId!, { attachmentPath, cleanup });
      }, 120_000);
      afterAll(async () => {
        await cleanup.disposeAsync();
        await restorePairedFixture();
      }, 120_000);

      it("reaches Zotero one time with its comment, after Obsidian and then Zotero start again", async () => {
        const { rdp } = authorizationFixture!;
        const before = await heldAnnotationKeys(rdp, ATTACHMENT_ITEM);
        const startZotero = await quitZotero(rdp, api);

        await armToolOnFirstPage(vaultId!, {
          attachmentPath,
          tool: "note",
          at: CLEAR,
        });
        await obRun(
          vaultId!,
          ({ page }, { attachmentPath, at }) => {
            const view = page.pdfView(attachmentPath)!;
            const { x, y } = page.clientOfFirstPage(view, at[0], at[1]);
            page.tap(x, y);
          },
          { attachmentPath, at: CLEAR },
        );
        await walk.sees(vaultId!, { sel: ".zt-pdf-mark-popup .cm-content" });
        await walk.type(vaultId!, COMMENT);
        await walk.press(vaultId!, "Escape");

        await walk.reload(vaultId!);
        await obRunUntil(
          vaultId!,
          async ({ zotlit }, { attachmentKey, comment }) => {
            const { annotationRepository, bridge } = zotlit.services;
            const list = await bridge.runPromise(
              annotationRepository.read(attachmentKey),
            );
            const marks = list!.annotations.filter(
              (mark) => mark.comment === comment,
            );
            return marks.map(
              ({ key }) =>
                bridge.runSync(annotationRepository.annotationState(key)).unsent
                  ?.kind,
            );
          },
          { attachmentKey: attachment.key, comment: COMMENT },
          {
            ready: (kinds) => kinds.length === 1 && kinds[0] === "waiting",
            what: "the mark to wait for Zotero after the restart of Obsidian",
          },
        );

        await startZotero();
        authorizationFixture!.rdp = await openZoteroRdp(debuggerPort!);
        await raiseWindow(vaultId!);
        const made = async () =>
          (
            await heldAnnotationKeys(authorizationFixture!.rdp, ATTACHMENT_ITEM)
          ).filter((key) => !before.includes(key));
        await expect.poll(made, { timeout: 45_000 }).toHaveLength(1);
        const [key] = await made();
        expect(await storedAnnotation(api, serverID, key!)).toMatchObject({
          annotationType: "note",
          annotationComment: COMMENT,
        });
        await obRunUntil(
          vaultId!,
          ({ zotlit }, { key }) => {
            const { annotationRepository, bridge } = zotlit.services;
            return (
              bridge.runSync(annotationRepository.annotationState(key))
                .unsent === null
            );
          },
          { key: key! },
          { what: "the mark to be saved" },
        );
        expect(await made()).toEqual([key]);
      }, 240_000);
    },
  );
});
