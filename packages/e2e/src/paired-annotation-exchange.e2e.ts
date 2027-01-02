import { copyFile, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import type { ExchangeSample, PagePoint } from "./annotation-exchange.ts";
import {
  CATALOG_SAMPLES,
  EXCHANGE_PDFS_ENV,
  FIXTURE_SAMPLES,
  rectDifferenceInPoints,
} from "./annotation-exchange.ts";
import { obRun, obRunUntil, readUntil, waitFor } from "./obsidian-cli.ts";
import { rdp, registerPairedReaderSession } from "./paired-reader-session.ts";
import {
  ATTACHMENT_ITEM,
  baseUrl,
  debuggerPort,
  environment,
  registerPairedRun,
  vaultId,
} from "./paired-run-fixture.ts";
import { heldAnnotationKeys } from "./paired-zotero.ts";
import { raiseWindow, settledGesture } from "./reader-gestures.ts";
import { e2eResultsDir } from "./results-dir.ts";

type Rect = readonly [number, number, number, number];

interface TextPosition {
  readonly pageIndex: number;
  readonly rects: readonly Rect[];
  readonly nextPageRects?: readonly Rect[];
}

interface HighlightData {
  readonly text: string;
  readonly sortIndex: string;
  readonly position: TextPosition;
}

interface Comparison {
  readonly sample: ExchangeSample;
  readonly direction: "ZotLit to Zotero" | "Zotero to ZotLit";
  readonly textEqual: boolean;
  readonly offsetDifference: number | null;
  readonly rectDifferenceInPoints: number;
  readonly rectCounts: readonly [stored: number, read: number];
}

/** Each of the two programs saves points with three decimals. */
const RECT_TOLERANCE = 0.002;

const ASSETS = resolve(import.meta.dirname, "../../scripts/lib/fixture/assets");
const catalogFolder = process.env[EXCHANGE_PDFS_ENV];
const sources: readonly (readonly [string, readonly ExchangeSample[]])[] = [
  ...Map.groupBy(FIXTURE_SAMPLES, ({ pdf }) => join(ASSETS, pdf)),
  ...(catalogFolder
    ? Map.groupBy(CATALOG_SAMPLES, ({ pdf }) =>
        join("/source", catalogFolder, `${pdf}.pdf`),
      )
    : []),
];

const inZotero = <T>(attachmentKey: string, body: string): Promise<T> =>
  rdp.json<T>(`(async () => {
    const item = Zotero.Items.getByLibraryAndKey(
      Zotero.Libraries.userLibraryID,
      ${JSON.stringify(attachmentKey)},
    );
    const reader = Zotero.Reader._readers.find(
      (candidate) => candidate.itemID === item.id,
    );
    const view = reader?._internalReader?._primaryView;
    ${body}
  })()`);

async function openInZotero(attachmentKey: string): Promise<void> {
  await inZotero(
    attachmentKey,
    `await Zotero.Reader.open(item.id); return "opened";`,
  );
  await waitFor(() => inZotero<boolean>(attachmentKey, `return !!view;`));
  await inZotero(
    attachmentKey,
    `await view.initializedPromise;
     view._iframeWindow.PDFViewerApplication.pdfViewer.currentScale = 1.5;
     return "ready";`,
  );
}

async function openInZotLit(
  attachmentKey: string,
  filePath: string,
): Promise<void> {
  await obRun(
    vaultId!,
    async ({ zotlit, page }, { attachmentKey }) => {
      const s = zotlit.services;
      await s.bridge.runPromise(s.zoteroReads.refresh);
      await page.until(
        "the Attachment index to resolve the sample PDF",
        () =>
          s.bridge.runSync(s.attachmentResolver.lookup(attachmentKey)).kind ===
          "resolved",
        30_000,
      );
      await s.bridge.runPromise(
        s.targetOpener.open({ kind: "attachment", attachmentKey }, "tab"),
      );
    },
    { attachmentKey },
    { timeoutMs: 60_000 },
  );
  await raiseWindow(vaultId!);
  await obRunUntil(
    vaultId!,
    ({ zotlit, page }, { attachmentKey, filePath }) => {
      const s = zotlit.services;
      const view = page.pdfView(filePath);
      if (!view?.reader) return false;
      view.reader.set({ zoom: 1.5 });
      const { target } =
        s.bridge.runSync(s.pdfAnnotationEditor.bindingFor(view))?.session ?? {};
      return target?.attachmentKey === attachmentKey;
    },
    { attachmentKey, filePath },
    { what: "the binding of the sample PDF" },
  );
}

async function highlightInZotLit(
  filePath: string,
  { from, to }: ExchangeSample,
): Promise<void> {
  await obRun(
    vaultId!,
    async ({ page }, { filePath, from, to }) => {
      const view = page.pdfView(filePath)!;
      const reader = view.reader!;
      const container = page.pageContainer(view);
      const clientOf = ([pageIndex, x, y]: PagePoint) => {
        const { div, viewport } = reader.pageAt(pageIndex)!;
        const box = div.getBoundingClientRect();
        const [left, top] = viewport.convertToViewportPoint(x, y) as [
          number,
          number,
        ];
        return {
          x: box.left + div.clientLeft + left,
          y: box.top + div.clientTop + top,
        };
      };
      await reader.navigate({ pageIndex: from[0] });
      const scrolledTo = async (point: PagePoint) => {
        const frame = container.getBoundingClientRect();
        const { x, y } = clientOf(point);
        container.scrollLeft += x - (frame.left + frame.width / 2);
        container.scrollTop += y - (frame.top + frame.height / 2);
        return await page.until(
          "an end of the passage in view",
          () => {
            const at = clientOf(point);
            return (
              document.elementFromPoint(at.x, at.y)?.closest(".textLayer") && at
            );
          },
          15_000,
        );
      };
      await page.takeTool(view, "highlight");
      await page
        .trusted(window)
        .dragText(await scrolledTo(from), () => scrolledTo(to));
    },
    { filePath, from, to },
    { timeoutMs: 60_000 },
  );
  await settledGesture(vaultId!, filePath);
}

const highlightInZotero = (
  attachmentKey: string,
  { from, to }: ExchangeSample,
): Promise<string> =>
  inZotero(
    attachmentKey,
    `const from = ${JSON.stringify(from)};
     const to = ${JSON.stringify(to)};
     const win = view._iframeWindow;
     const viewer = win.PDFViewerApplication.pdfViewer;
     const container = win.document.getElementById("viewerContainer");
     const until = async (what, ok) => {
       for (let i = 0; i < 200 && !ok(); i++) await Zotero.Promise.delay(50);
       if (!ok()) throw new Error("Zotero does not have " + what);
     };
     viewer.currentPageNumber = from[0] + 1;
     for (const pageIndex of [from[0], to[0]]) await view._ensureBasicPageData(pageIndex);
     const clientOf = ([pageIndex, x, y]) => {
       const page = viewer.getPageView(pageIndex);
       const box = page.div.getBoundingClientRect();
       const [left, top] = page.viewport.convertToViewportPoint(x, y);
       return [box.left + page.div.clientLeft + left, box.top + page.div.clientTop + top];
     };
     const scrolledTo = async (point) => {
       const frame = container.getBoundingClientRect();
       const [x, y] = clientOf(point);
       container.scrollLeft += x - (frame.left + frame.width / 2);
       container.scrollTop += y - (frame.top + frame.height / 2);
       // A page that was never in view can still have the size of the first page.
       const { div } = viewer.getPageView(point[0]);
       await until("the page in view", () => div.querySelector(".textLayer"));
       return clientOf(point);
     };
     reader._internalReader.setTool(
       Components.utils.cloneInto({ type: "highlight", color: "#ffd400" }, reader._iframeWindow),
     );
     const chromeWin = Components.utils.unwaiveXrays(win);
     // Zotero 10 has only the older call of the two.
     const send = (type, [x, y], buttons) => chromeWin.synthesizeMouseEvent
       ? chromeWin.synthesizeMouseEvent(
           type, x, y,
           { button: 0, buttons, clickCount: 1, inputSource: 1 },
           { isDOMEventSynthesized: false },
         )
       : chromeWin.windowUtils.sendMouseEvent(
           type, x, y, 0, 1, 0, false, 0.5, 1, false, false, buttons,
         );
     await until("the highlight tool", () => view._tool?.type === "highlight");
     const start = await scrolledTo(from);
     send("mousemove", start, 0);
     send("mousedown", start, 1);
     const end = await scrolledTo(to);
     // Zotero ignores the pointer for a moment after a scroll.
     await until("a selection", () => {
       send("mousemove", end, 1);
       const [range] = view._selectionRanges;
       return range && !range.collapsed;
     });
     send("mouseup", end, 0);
     return "drawn";`,
  );

const readInZotero = (
  attachmentKey: string,
  position: TextPosition,
): Promise<HighlightData> =>
  inZotero(
    attachmentKey,
    `const position = ${JSON.stringify(position)};
     const pages = [position.pageIndex, ...(position.nextPageRects ? [position.pageIndex + 1] : [])];
     for (const pageIndex of pages) await view._ensureBasicPageData(pageIndex);
     const inReader = (value) => Components.utils.cloneInto(value, reader._iframeWindow);
     const [x1, y1, x2, y2] = (position.nextPageRects ?? position.rects).at(-1);
     const pageIndex = pages.at(-1);
     // The end of a highlight has a handle. Its side follows the direction of the text.
     for (const point of [[x2, (y1 + y2) / 2], [(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2], [x1, (y1 + y2) / 2]]) {
       const action = view.getSelectedAnnotationAction(
         inReader({ type: "highlight", position }),
         inReader({ pageIndex, rects: [[...point, ...point]] }),
       );
       if (action?.type !== "updateAnnotationRange") continue;
       const { text, position: read } = view._getAnnotationFromSelectionRanges(action.selectionRanges, "highlight");
       return { text, position: read, sortIndex: view.getAnnotationMeta(inReader(position)).sortIndex };
     }
     throw new Error("Zotero has no handle at the end of the highlight");`,
  );

const readInZotLit = (
  filePath: string,
  position: TextPosition,
): Promise<HighlightData> =>
  obRun(
    vaultId!,
    async ({ zotlit, page }, { filePath, position }) => {
      const s = zotlit.services;
      const binding = s.bridge.runSync(
        s.pdfAnnotationEditor.bindingFor(page.pdfView(filePath)),
      )!;
      const steppedOut = await binding.adjustRange({
        position,
        end: "end",
        step: "right",
      });
      const { text, ...read } = (await binding.adjustRange({
        position: steppedOut!,
        end: "end",
        step: "left",
      }))!;
      return {
        text,
        position: read,
        sortIndex: (await binding.sortIndex(position))!,
      };
    },
    { filePath, position },
  );

const heldInZotLit = (attachmentKey: string): Promise<string> =>
  obRun(
    vaultId!,
    async ({ zotlit }, { attachmentKey }) => {
      const { annotationRepository: repository, bridge } = zotlit.services;
      const capability = await bridge.runPromise(
        repository.capabilityFor(attachmentKey),
      );
      const list = await bridge
        .runPromise(repository.read(attachmentKey))
        .catch((error: unknown) => String(error));
      if (typeof list === "string" || list === null)
        return JSON.stringify({ capability, list });
      const annotations = await Promise.all(
        list.annotations.map(async ({ key, type }) => {
          const { mutation, unsent } = await bridge.runPromise(
            repository.annotationState(key),
          );
          return { key, type, mutation, unsent };
        }),
      );
      return JSON.stringify({
        capability,
        source: list.source.kind,
        annotations,
      });
    },
    { attachmentKey },
  );

async function madeBy(
  maker: "ZotLit" | "Zotero",
  attachmentKey: string,
  gesture: () => Promise<unknown>,
): Promise<HighlightData> {
  await gesture();
  const all = await readUntil(
    // The position is null until Zotero has the data of a new annotation.
    () =>
      inZotero<
        {
          readonly key: string;
          readonly text: string;
          readonly sortIndex: string;
          readonly position: TextPosition | null;
        }[]
      >(
        attachmentKey,
        `return item.getAnnotations().map((annotation) => ({
           key: annotation.key,
           text: annotation.annotationText,
           sortIndex: annotation.annotationSortIndex,
           position: annotation.annotationPosition ? JSON.parse(annotation.annotationPosition) : null,
         }));`,
      ),
    (annotations) => annotations.some(({ position }) => position !== null),
    { what: `the highlight that ${maker} makes, in Zotero` },
  ).catch(async (error: unknown) => {
    if (maker === "Zotero") throw error;
    throw new Error(
      `${(error as Error).message}; in ZotLit: ${await heldInZotLit(attachmentKey).catch((held: unknown) => String(held))}`,
      { cause: error },
    );
  });
  const { text, sortIndex, position } = all.find(
    ({ position }) => position !== null,
  )!;
  // Zotero starts no highlight on another highlight, so the next maker needs a clear page.
  await inZotero(
    attachmentKey,
    `for (const annotation of item.getAnnotations()) await annotation.eraseTx();
     return "erased";`,
  );
  return { text, sortIndex, position: position! };
}

/** ZotLit joins two lines of Chinese or Japanese with no space. Zotero stores text in NFC, but reads a Hangul syllable of a PDF as its parts. */
const comparable = (text: string, { language }: ExchangeSample) =>
  text
    .replaceAll(
      /\s+/gu,
      language === "Chinese" || language === "Japanese" ? "" : " ",
    )
    .trim()
    .normalize("NFC");

function offsetDifference(stored: string, read: string): number | null {
  const [storedPage, storedOffset, storedTop] = stored.split("|");
  const [page, offset, top] = read.split("|");
  return page === storedPage && top === storedTop
    ? Math.abs(Number(offset) - Number(storedOffset))
    : null;
}

function compare(
  sample: ExchangeSample,
  stored: HighlightData,
  read: HighlightData,
) {
  return {
    textEqual:
      comparable(stored.text, sample) === comparable(read.text, sample),
    offsetDifference: offsetDifference(stored.sortIndex, read.sortIndex),
    rectDifferenceInPoints: Math.max(
      rectDifferenceInPoints(stored.position.rects, read.position.rects),
      rectDifferenceInPoints(
        stored.position.nextPageRects ?? [],
        read.position.nextPageRects ?? [],
      ),
    ),
    rectCounts: [stored, read].map(
      ({ position }) =>
        position.rects.length + (position.nextPageRects?.length ?? 0),
    ) as [number, number],
  };
}

const isSame = ({
  textEqual,
  offsetDifference,
  rectDifferenceInPoints,
}: Comparison): boolean =>
  textEqual &&
  offsetDifference !== null &&
  // Zotero 11 counts from the rounded rect: a highlight that starts in a word can start one character later.
  offsetDifference <= 1 &&
  rectDifferenceInPoints <= RECT_TOLERANCE;

describe.skipIf(!baseUrl || debuggerPort === 0 || !vaultId)(
  "Paired Run",
  () => {
    registerPairedRun();
    registerPairedReaderSession();

    const comparisons: Comparison[] = [];

    afterAll(async () => {
      await writeFile(
        join(e2eResultsDir(), "annotation-exchange.json"),
        JSON.stringify(comparisons, null, 2),
      );
    });

    it("blocks the first highlight in a read-only group PDF", async () => {
      const { key, path, libraryID } = await rdp.json<{
        key: string;
        path: string;
        libraryID: number;
      }>(`(async () => {
        const group = Zotero.Groups.get(990117);
        const file = await ${ATTACHMENT_ITEM}.getFilePathAsync();
        const item = await Zotero.Attachments.importFromFile({
          file, libraryID: group.libraryID, saveOptions: { skipEditCheck: true },
        });
        return { key: item.key, path: await item.getFilePathAsync(), libraryID: item.libraryID };
      })()`);
      const item = `Zotero.Items.getByLibraryAndKey(${libraryID}, ${JSON.stringify(key)})`;
      await using cleanup = new AsyncDisposableStack();
      cleanup.defer(async () => {
        await rdp.json(
          `${item}.eraseTx({ skipEditCheck: true }).then(() => true)`,
        );
      });
      const attachmentKey = `${key}g990117`;
      const filePath = `file:${path}`;
      cleanup.defer(async () => {
        await obRun(
          vaultId!,
          ({ page }, { filePath }) => page.pdfView(filePath)?.leaf.detach(),
          { filePath },
        );
      });
      await openInZotLit(attachmentKey, filePath);
      const result = await obRun(
        vaultId!,
        async ({ page, zotlit }, { attachmentKey, filePath }) => {
          const { bridge, annotationRepository, pdfAnnotationEditor } =
            zotlit.services;
          const view = page.pdfView(filePath)!;
          const binding = bridge.runSync(pdfAnnotationEditor.bindingFor(view))!;
          await binding.refreshed;
          const reader = view.reader!;
          const line = await page.until(
            "text on the first page",
            () =>
              Array.from(
                reader.pageAt(0)?.div.querySelectorAll(".textLayer span") ?? [],
              ).find((span) => {
                const box = span.getBoundingClientRect();
                return (
                  box.width > 100 &&
                  document.elementFromPoint(
                    box.left + 5,
                    box.top + box.height / 2,
                  ) === span
                );
              }),
            15_000,
          );
          const { left, top, height } = line.getBoundingClientRect();
          const y = top + height / 2;
          const input = page.trusted(window);
          await input.dragText({ x: left + 5, y }, async () => ({
            x: left + 95,
            y,
          }));
          await binding.settled;
          const access = bridge.runSync(
            annotationRepository.capabilityFor(attachmentKey),
          );
          await input.key("3");
          await binding.gestured;
          const list = await bridge.runPromise(
            annotationRepository.read(attachmentKey),
          );
          return {
            access: access.kind === "read-only" ? access.reason : access.kind,
            annotations: list?.annotations.length,
          };
        },
        { attachmentKey, filePath },
      );
      expect(result).toEqual({
        access: "library-read-only",
        annotations: 0,
      });
      expect(await heldAnnotationKeys(rdp, item)).toEqual([]);
    }, 120_000);

    it.for(sources)(
      "keeps the text, the order and the rects of highlights between ZotLit and Zotero in %s",
      { timeout: 300_000 },
      async ([source, samples]) => {
        const filePath = `attachments/exchange-${basename(source)}`;
        const file = join(environment!.vaultPath, filePath);
        await using local = new AsyncDisposableStack();
        local.defer(() => rm(file, { force: true }));
        await copyFile(source, file);
        const attachmentKey = await rdp.json<string>(
          `Zotero.Attachments.linkFromFile({ file: ${JSON.stringify(file)} }).then(({ key }) => key)`,
        );
        local.defer(async () => {
          await inZotero(
            attachmentKey,
            `reader?.close(); await item.eraseTx(); return "erased";`,
          );
        });
        local.defer(async () => {
          await obRun(
            vaultId!,
            ({ page }, { filePath }) => page.pdfView(filePath)?.leaf.detach(),
            { filePath },
          );
        });
        await openInZotero(attachmentKey);
        await openInZotLit(attachmentKey, filePath);

        const found: Comparison[] = [];
        for (const sample of samples) {
          const ours = await madeBy("ZotLit", attachmentKey, () =>
            highlightInZotLit(filePath, sample),
          );
          const theirs = await madeBy("Zotero", attachmentKey, () =>
            highlightInZotero(attachmentKey, sample),
          );
          const oursInZotero = await readInZotero(attachmentKey, ours.position);
          const theirsInZotLit = await readInZotLit(filePath, theirs.position);
          found.push(
            {
              sample,
              direction: "ZotLit to Zotero",
              ...compare(sample, ours, oursInZotero),
            },
            {
              sample,
              direction: "Zotero to ZotLit",
              ...compare(sample, theirs, theirsInZotLit),
            },
          );
        }
        comparisons.push(...found);
        expect(found.filter((comparison) => !isSame(comparison))).toEqual([]);
      },
    );
  },
);
