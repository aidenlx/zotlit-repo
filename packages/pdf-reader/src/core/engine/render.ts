import type { PDFPageProxy } from "#/pdfjs.ts";
import * as Effect from "effect/Effect";

export function renderPage(
  page: PDFPageProxy,
  parameters: Parameters<PDFPageProxy["render"]>[0],
): Effect.Effect<void> {
  return Effect.callback<void>((resume) => {
    const task = page.render(parameters);
    task.promise.then(
      () => resume(Effect.void),
      (error: unknown) => resume(Effect.die(error)),
    );
    return Effect.sync(() => task.cancel());
  });
}
