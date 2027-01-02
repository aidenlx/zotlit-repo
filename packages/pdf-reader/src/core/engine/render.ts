import type { PDFPageProxy } from "#/pdfjs.ts";
import * as Effect from "effect/Effect";

import { MissingImagesException } from "@zotlit/pdfjs/lib";

import { PdfRenderError } from "#/core/engine/error.ts";

const isPaintedWithGaps = (cause: unknown) =>
  cause instanceof MissingImagesException;

export function renderPage(
  page: PDFPageProxy,
  parameters: Parameters<PDFPageProxy["render"]>[0],
): Effect.Effect<void, PdfRenderError> {
  return Effect.callback<void, PdfRenderError>((resume) => {
    const task = page.render(parameters);
    task.promise.then(
      () => resume(Effect.void),
      (cause: unknown) =>
        resume(
          isPaintedWithGaps(cause)
            ? Effect.void
            : Effect.fail(PdfRenderError.make({ cause })),
        ),
    );
    return Effect.sync(() => task.cancel());
  });
}
