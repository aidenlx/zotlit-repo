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
import { reloadWindow, restartApp } from "./window-reload.ts";

const NOTE = {
  tool: "note",
  at: [150, 250],
  field: ".zt-pdf-mark-popup .cm-content",
  words: "Read again before Zotero opens",
} as const;
/** The user does not close its field before Obsidian quits. */
const TEXT = {
  tool: "text",
  at: [150, 350],
  field: ".zt-pdf-text-draft",
  words: "Half a sentence",
} as const;

describe.skipIf(!baseUrl)("Paired Run", () => {
  registerPairedRun();

  describe.skipIf(debuggerPort === null || debuggerPort === 0 || !vaultId)(
    "marks made without Zotero",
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

      const typeInNewMark = async ({
        tool,
        at,
        field,
        words,
      }: typeof NOTE | typeof TEXT) => {
        await armToolOnFirstPage(vaultId!, { attachmentPath, tool, at });
        await obRun(
          vaultId!,
          ({ page }, { attachmentPath, at }) => {
            const view = page.pdfView(attachmentPath)!;
            const { x, y } = page.clientOfFirstPage(view, at[0], at[1]);
            page.tap(x, y);
          },
          { attachmentPath, at },
        );
        await walk.sees(vaultId!, { sel: field });
        await walk.type(vaultId!, words);
      };

      it("reach Zotero one time with their words, after Obsidian quits with a field open and then Zotero starts again", async () => {
        const { rdp } = authorizationFixture!;
        const before = await heldAnnotationKeys(rdp, ATTACHMENT_ITEM);
        const startZotero = await quitZotero(rdp, api);

        await typeInNewMark(NOTE);
        await walk.press(vaultId!, "Escape");
        await typeInNewMark(TEXT);

        await reloadWindow(vaultId!, restartApp);
        await obRunUntil(
          vaultId!,
          async ({ zotlit }, { attachmentKey, words }) => {
            const { annotationRepository, bridge } = zotlit.services;
            const list = await bridge.runPromise(
              annotationRepository.read(attachmentKey),
            );
            return list!.annotations
              .filter(
                ({ key }) =>
                  bridge.runSync(annotationRepository.annotationState(key))
                    .unsent?.kind === "waiting",
              )
              .map(({ comment }) => comment)
              .filter((comment) => words.some((own) => own === comment));
          },
          { attachmentKey: attachment.key, words: [NOTE.words, TEXT.words] },
          {
            ready: (waiting) => waiting.length === 2,
            what: "both marks to wait for Zotero after the restart of Obsidian",
          },
        );

        await startZotero();
        authorizationFixture!.rdp = await openZoteroRdp(debuggerPort!);
        await raiseWindow(vaultId!);
        const made = async () =>
          (
            await heldAnnotationKeys(authorizationFixture!.rdp, ATTACHMENT_ITEM)
          ).filter((key) => !before.includes(key));
        await expect.poll(made, { timeout: 45_000 }).toHaveLength(2);
        const keys = await made();
        const stored = await Promise.all(
          keys.map((key) => storedAnnotation(api, serverID, key)),
        );
        expect(
          Object.fromEntries(
            stored.map((mark) => [mark.annotationType, mark.annotationComment]),
          ),
        ).toEqual({ note: NOTE.words, text: TEXT.words });
        await obRunUntil(
          vaultId!,
          ({ zotlit }, { keys }) => {
            const { annotationRepository, bridge } = zotlit.services;
            return keys.every(
              (key) =>
                bridge.runSync(annotationRepository.annotationState(key))
                  .unsent === null,
            );
          },
          { keys },
          { what: "both marks to be saved" },
        );
        expect(await made()).toEqual(keys);
      }, 240_000);
    },
  );
});
