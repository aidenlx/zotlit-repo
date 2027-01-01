import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { obRun, waitFor } from "./obsidian-cli.ts";
import {
  annotationKeys,
  madeSince,
  rdp,
  expectPdfUnchanged,
  registerPairedReaderSession,
} from "./paired-reader-session.ts";
import {
  ATTACHMENT_ITEM,
  api,
  attachment,
  attachmentPath,
  baseUrl,
  debuggerPort,
  registerPairedRun,
  serverID,
  vaultId,
} from "./paired-run-fixture.ts";
import {
  eraseAnnotations,
  freshAnnotationKey,
  heldAnnotationKeys,
  storedAnnotation,
  zoteroFetch,
} from "./paired-zotero.ts";
import { armToolOnFirstPage, raiseWindow } from "./reader-gestures.ts";
import * as walk from "./walk/walk.ts";

describe.skipIf(!baseUrl)("Paired Run", () => {
  registerPairedRun();

  describe.skipIf(debuggerPort === null || debuggerPort === 0 || !vaultId)(
    "ZotLit and Zotero on one Fixture",
    () => {
      registerPairedReaderSession();

      describe("free text on the first page", () => {
        let held: readonly string[] = [];
        beforeAll(async () => {
          held = await annotationKeys();
        });

        afterEach(async () => {
          await eraseAnnotations(rdp, await madeSince(held));
        });

        it("draws a two-line text Annotation from Zotero as two lines", async () => {
          await raiseWindow(vaultId!);
          const before = await heldAnnotationKeys(rdp, ATTACHMENT_ITEM);
          const apiKey = await obRun(
            vaultId!,
            async ({ app, page }) => {
              return page.json<{ key: string }>(
                app.secretStorage.getSecret(
                  "zotlit-zotero-write-authorization",
                )!,
              ).key;
            },
            undefined,
          );
          const written = await zoteroFetch(api, "users/0/items", {
            method: "POST",
            headers: {
              "Zotero-Server-ID": serverID,
              "Zotero-API-Key": apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify([
              {
                annotationType: "text",
                itemType: "annotation",
                parentItem: attachment.key,
                annotationComment: "Two\nlines",
                annotationColor: "#ff6666",
                annotationPageLabel: "1",
                annotationSortIndex: "00000|000000|00602",
                annotationPosition: JSON.stringify({
                  pageIndex: 0,
                  fontSize: 14,
                  rotation: 0,
                  rects: [[60, 150, 200, 190]],
                }),
              },
            ]),
          });
          expect(written.status).toBe(200);
          const textKey = await freshAnnotationKey(rdp, {
            item: ATTACHMENT_ITEM,
            before,
          });
          await obRun(
            vaultId!,
            async (
              { zotlit },
              { attachmentKey }: { attachmentKey: string },
            ) => {
              await zotlit.services.bridge.runPromise(
                zotlit.services.annotationRepository.refresh(attachmentKey),
              );
            },
            { attachmentKey: attachment.key },
          );

          let lines: [string, string, number][] = [];
          expect(
            await waitFor(async () => {
              const answer = await obRun(
                vaultId!,
                async (
                  { page: pageHelpers },
                  {
                    attachmentPath,
                    textKey,
                  }: { attachmentPath: string; textKey: string },
                ) => {
                  const view = pageHelpers.pdfView(attachmentPath)!;
                  if (view == null) return "no view";
                  void view.reader!.navigate({ pageIndex: 0 });
                  const mark =
                    view.containerEl.querySelector<SVGGraphicsElement>(
                      `.zt-pdf-annotation-mark[data-zotero-annotation-key=${JSON.stringify(textKey)}]`,
                    );
                  if (!mark) return "none";
                  return JSON.stringify(
                    [...mark.children].map((line) => [
                      line.textContent,
                      Number(line.getAttribute("y")).toFixed(3),
                      Number(
                        (line as SVGTextContentElement)
                          .getComputedTextLength()
                          .toFixed(3),
                      ),
                    ]),
                  );
                },
                { attachmentPath, textKey },
              );
              if (!answer.startsWith("[")) return false;
              lines = JSON.parse(answer) as typeof lines;
              return lines.length > 0;
            }),
          ).toBe(true);
          expect(lines.map(([line]) => line)).toEqual(["Two", "lines"]);
          expect(Number(lines[1]![1]) - Number(lines[0]![1])).toBeCloseTo(
            16.8,
            3,
          );
        }, 120000);

        it("keeps a new text open for the Escape of an input method, and saves its two lines at the next Escape", async () => {
          const at = [150, 350] as const;
          await armToolOnFirstPage(vaultId!, {
            attachmentPath,
            tool: "text",
            at,
          });
          const before = await heldAnnotationKeys(rdp, ATTACHMENT_ITEM);
          await obRun(
            vaultId!,
            ({ page }, { attachmentPath, at }) => {
              const view = page.pdfView(attachmentPath)!;
              const { x, y } = page.clientOfFirstPage(view, at[0], at[1]);
              page.tap(x, y);
            },
            { attachmentPath, at },
          );
          await walk.sees(vaultId!, { sel: ".zt-pdf-text-draft" });

          await walk.compose(vaultId!, "ni");
          await walk.press(vaultId!, "Escape");
          await walk.type(vaultId!, "Two lines\nof text");
          await walk.press(vaultId!, "Escape");

          const key = await freshAnnotationKey(rdp, {
            item: ATTACHMENT_ITEM,
            before,
          });
          expect(await storedAnnotation(api, serverID, key)).toMatchObject({
            annotationType: "text",
            annotationComment: "Two lines\nof text",
          });
        }, 120_000);
      });

      it("leaves the Attachment's PDF byte-identical", expectPdfUnchanged);
    },
  );
});
