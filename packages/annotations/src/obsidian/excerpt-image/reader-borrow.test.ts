import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { it } from "@effect/vitest";
import { Cause, DateTime, Deferred, Effect, Exit, Fiber } from "effect";
import { mkdtemp, rm, truncate, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, vi } from "vitest";

import type {
  BorrowedExcerptDocument,
  ExcerptCropPage,
  ExcerptReaderDocuments,
} from "./reader-borrow.ts";
import { MAX_PDF_BYTES, borrowedExcerptPage } from "./reader-borrow.ts";

const folders: string[] = [];

const LATER_MTIME_SECONDS =
  DateTime.makeUnsafe("2030-01-01T00:00:00Z").epochMilliseconds / 1000;

afterEach(async () => {
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

async function pdfFile(bytes: Uint8Array): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "zotlit-reader-borrow-"));
  folders.push(folder);
  const path = join(folder, "paper.pdf");
  await writeFile(path, bytes);
  return path;
}

function entering<A>(answer: Promise<A>) {
  const entered = Deferred.makeUnsafe<void>();
  return {
    entered: Deferred.await(entered),
    answer: () => {
      Deferred.doneUnsafe(entered, Effect.void);
      return answer;
    },
  };
}

function readerDocument(options: {
  path: string;
  bytes: Uint8Array | null;
  page?: ExcerptCropPage | null;
}) {
  const page: ExcerptCropPage = options.page ?? {
    view: [0, 0, 612, 792],
    getViewport: () => ({ convertToViewportPoint: (x, y) => [x, y] }),
    render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
  };
  const document_ = { name: "reader-document" };
  const bytes = vi.fn(async () => options.bytes);
  const readPage = vi.fn(async (): Promise<ExcerptCropPage | null> => page);
  const current = vi.fn(() => true);
  const borrowed: BorrowedExcerptDocument = {
    path: options.path,
    document: document_,
    bytes,
    page: readPage,
    current,
  };
  const readers: ExcerptReaderDocuments = {
    borrow: vi.fn(() => borrowed),
  };
  return { readers, borrowed, bytes, page: readPage, answered: page, current };
}

it.effect(
  "borrows a document whose own bytes are the file's current bytes",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([1, 2, 3, 4]),
      });

      const page = yield* borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 2,
      });

      expect(page?.page).toBe(reader.answered);
      expect(reader.page.mock.calls).toEqual([[2]]);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "refuses a document whose bytes differ from the file at the same size",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([9, 9, 9, 9]),
      });

      const borrowedExcerptPageResult = yield* borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 0,
      });
      expect(borrowedExcerptPageResult).toBeNull();
      expect(reader.page).not.toHaveBeenCalled();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "remembers one refusal per document revision instead of re-reading the file",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([9, 9, 9, 9]),
      });

      const borrow = () =>
        borrowedExcerptPage({
          readers: reader.readers,
          path,
          pageIndex: 0,
        });
      const borrowResult = yield* borrow();
      expect(borrowResult).toBeNull();
      const borrowResult2 = yield* borrow();
      expect(borrowResult2).toBeNull();

      expect(reader.bytes).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("proves again once the file moves past the remembered revision", () =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() =>
      pdfFile(new Uint8Array([1, 2, 3, 4])),
    );
    const reader = readerDocument({
      path,
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    const borrow = () =>
      borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 0,
      });
    const borrowResult = yield* borrow();
    expect(borrowResult).toMatchObject({ page: reader.answered });

    yield* Effect.promise(() => writeFile(path, new Uint8Array([5, 6, 7, 8])));
    yield* Effect.promise(() =>
      utimes(path, LATER_MTIME_SECONDS, LATER_MTIME_SECONDS),
    );

    const borrowResult2 = yield* borrow();
    expect(borrowResult2).toBeNull();
    expect(reader.page).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "borrows the reader's replacement document once it holds the file's bytes again",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const stale = readerDocument({
        path,
        bytes: new Uint8Array([9, 9, 9, 9]),
      });
      const borrowedExcerptPageResult = yield* borrowedExcerptPage({
        readers: stale.readers,
        path,
        pageIndex: 0,
      });
      expect(borrowedExcerptPageResult).toBeNull();

      const reloaded = readerDocument({
        path,
        bytes: new Uint8Array([1, 2, 3, 4]),
      });
      const borrowedExcerptPageResult2 = yield* borrowedExcerptPage({
        readers: reloaded.readers,
        path,
        pageIndex: 0,
      });
      expect(borrowedExcerptPageResult2).toMatchObject({
        page: reloaded.answered,
      });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "refuses a document loaded long before the request when the file changed since",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([1, 2, 3, 4]),
      });
      yield* Effect.promise(() => writeFile(path, new Uint8Array([5, 6])));
      yield* Effect.promise(() =>
        utimes(path, LATER_MTIME_SECONDS, LATER_MTIME_SECONDS),
      );

      const borrowedExcerptPageResult = yield* borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 0,
      });
      expect(borrowedExcerptPageResult).toBeNull();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("refuses a document whose bytes the host cannot answer", () =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() =>
      pdfFile(new Uint8Array([1, 2, 3, 4])),
    );
    const reader = readerDocument({ path, bytes: null });

    const borrowedExcerptPageResult = yield* borrowedExcerptPage({
      readers: reader.readers,
      path,
      pageIndex: 0,
    });
    expect(borrowedExcerptPageResult).toBeNull();
    expect(reader.page).not.toHaveBeenCalled();
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("refuses a reader that holds no document for the file", () =>
  Effect.gen(function* () {
    const readers: ExcerptReaderDocuments = { borrow: vi.fn(() => null) };

    const borrowedExcerptPageResult = yield* borrowedExcerptPage({
      readers,
      path: "/vault/missing.pdf",
      pageIndex: 0,
    });
    expect(borrowedExcerptPageResult).toBeNull();
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "refuses a page the reader no longer holds, though its bytes matched",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([1, 2, 3, 4]),
      });
      reader.page.mockResolvedValue(null);

      const borrowedExcerptPageResult = yield* borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 0,
      });
      expect(borrowedExcerptPageResult).toBeNull();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "refuses a page the reader withdrew while its read was in flight",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([1, 2, 3, 4]),
      });
      const reading = Promise.withResolvers<ExcerptCropPage | null>();
      const page = entering(reading.promise);
      reader.page.mockImplementation(page.answer);

      const pending = yield* borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 0,
      }).pipe(Effect.forkChild);
      yield* page.entered;
      expect(reader.page).toHaveBeenCalledTimes(1);
      reader.current.mockReturnValue(false);
      reading.resolve(reader.answered);

      const pendingResult = yield* Fiber.join(pending);
      expect(pendingResult).toBeNull();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("stops waiting on a borrowed document read that never settles", () =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() =>
      pdfFile(new Uint8Array([1, 2, 3, 4])),
    );
    const reader = readerDocument({
      path,
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    const reading = Promise.withResolvers<Uint8Array | null>();
    const bytes = entering(reading.promise);
    reader.bytes.mockImplementation(bytes.answer);

    const pending = yield* borrowedExcerptPage({
      readers: reader.readers,
      path,
      pageIndex: 0,
    }).pipe(Effect.forkChild);
    yield* bytes.entered;
    expect(reader.bytes).toHaveBeenCalledTimes(1);
    yield* Fiber.interrupt(pending);

    const exit = yield* Fiber.await(pending);
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
      true,
    );
    expect(reader.page).not.toHaveBeenCalled();
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("stops waiting on a borrowed page read that never settles", () =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() =>
      pdfFile(new Uint8Array([1, 2, 3, 4])),
    );
    const render = vi.fn(() => ({
      promise: Promise.resolve(),
      cancel: vi.fn(),
    }));
    const answered: ExcerptCropPage = {
      view: [0, 0, 612, 792],
      getViewport: () => ({ convertToViewportPoint: (x, y) => [x, y] }),
      render,
    };
    const reader = readerDocument({
      path,
      bytes: new Uint8Array([1, 2, 3, 4]),
      page: answered,
    });
    const reading = Promise.withResolvers<ExcerptCropPage | null>();
    const page = entering(reading.promise);
    reader.page.mockImplementation(page.answer);

    const pending = yield* borrowedExcerptPage({
      readers: reader.readers,
      path,
      pageIndex: 0,
    }).pipe(Effect.forkChild);
    yield* page.entered;
    expect(reader.page).toHaveBeenCalledTimes(1);
    yield* Fiber.interrupt(pending);
    const exit = yield* Fiber.await(pending);
    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(
      true,
    );

    reading.resolve(answered);
    expect(render).not.toHaveBeenCalled();
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect(
  "refuses a file past the borrow limit without reading its document",
  () =>
    Effect.gen(function* () {
      const path = yield* Effect.promise(() =>
        pdfFile(new Uint8Array([1, 2, 3, 4])),
      );
      yield* Effect.promise(() => truncate(path, MAX_PDF_BYTES + 1));
      const reader = readerDocument({
        path,
        bytes: new Uint8Array([1, 2, 3, 4]),
      });

      const borrowedExcerptPageResult = yield* borrowedExcerptPage({
        readers: reader.readers,
        path,
        pageIndex: 0,
      });
      expect(borrowedExcerptPageResult).toBeNull();
      expect(reader.bytes).not.toHaveBeenCalled();
    }).pipe(Effect.provide(NodeFileSystem.layer)),
);

it.effect("answers null while no reader documents are wired", () =>
  Effect.gen(function* () {
    const path = yield* Effect.promise(() =>
      pdfFile(new Uint8Array([1, 2, 3, 4])),
    );

    const borrowedExcerptPageResult = yield* borrowedExcerptPage({
      readers: undefined,
      path,
      pageIndex: 0,
    });
    expect(borrowedExcerptPageResult).toBeNull();
  }).pipe(Effect.provide(NodeFileSystem.layer)),
);
