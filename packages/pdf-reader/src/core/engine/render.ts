import type { PDFPageProxy } from "#/pdfjs.ts";
import * as Effect from "effect/Effect";

import { PdfRenderError } from "#/core/engine/error.ts";

export function renderPage(
  page: PDFPageProxy,
  parameters: Parameters<PDFPageProxy["render"]>[0],
): Effect.Effect<void, PdfRenderError> {
  return Effect.callback<void, PdfRenderError>((resume) => {
    const task = page.render(parameters);
    task.promise.then(
      () => resume(Effect.void),
      (cause: unknown) => resume(Effect.fail(PdfRenderError.make({ cause }))),
    );
    return Effect.sync(() => task.cancel());
  });
}
