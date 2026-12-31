import { expect, it, vi } from "vitest";

import { borrowReaderDocument, readerAt } from "./borrow.ts";

import {
  pdfPage,
  readerDocument,
} from "#__fixtures__/pdf-annotation-editor.ts";

const PATH = "/vault/paper.pdf";

const opened = () => {
  const page = pdfPage();
  return { ...readerDocument({ pdfPage: page }), page };
};

it("matches a path in another letter case only where the system folds case", () => {
  const readers = [{ absolutePath: null }, { absolutePath: PATH }];

  expect(readerAt(readers, "/vault/Paper.PDF", "darwin")).toBe(readers[1]);
  expect(readerAt(readers, "/vault/Paper.PDF", "linux")).toBeUndefined();
  expect(readerAt(readers, PATH, "linux")).toBe(readers[1]);
});

it("answers nothing while the reader has not opened its document", () => {
  expect(borrowReaderDocument(null, PATH)).toBeNull();
  expect(borrowReaderDocument(opened().document, null)).toBeNull();
});

it("withdraws a lent document when the reader closes or replaces it", async () => {
  const first = opened();
  const borrowed = borrowReaderDocument(first.document, PATH);
  expect(await borrowed?.page(0)).toBe(first.page);

  first.retire();

  expect(borrowReaderDocument(first.document, PATH)).toBeNull();
  expect(borrowed!.current()).toBe(false);
  expect(await borrowed!.page(0)).toBeNull();
});

it("answers no bytes for a document whose read fails", async () => {
  const { document } = opened();
  vi.spyOn(document, "bytes").mockRejectedValueOnce(
    new Error("Worker was destroyed"),
  );

  const borrowed = borrowReaderDocument(document, PATH);

  expect(borrowed).not.toBeNull();
  expect(await borrowed?.bytes()).toBeNull();
});
