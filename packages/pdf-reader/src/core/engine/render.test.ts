import type { PDFPageProxy } from "#/pdfjs.ts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { PdfRenderError } from "#/core/engine/error.ts";
import { renderPage } from "#/core/engine/render.ts";

it.effect(
  "fails with a PdfRenderError when pdf.js cannot render the page",
  () =>
    Effect.gen(function* () {
      const broken = new Error("Invalid page content");
      const page = Object.assign(
        {} satisfies Partial<PDFPageProxy> as PDFPageProxy,
        {
          render: () => ({ promise: Promise.reject(broken), cancel: () => {} }),
        },
      );

      const error = yield* Effect.flip(
        renderPage(page, {} as Parameters<PDFPageProxy["render"]>[0]),
      );

      expect(error).toBeInstanceOf(PdfRenderError);
      expect(error.cause).toBe(broken);
    }),
);
