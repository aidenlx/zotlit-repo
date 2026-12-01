import type { HeadlessDocument } from "#/core/document/document.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

import { PdfLoadError } from "#/core/engine/error.ts";

const isPdfLoadError = Schema.is(PdfLoadError);

export function acquireDocument(
  load: (signal: AbortSignal) => Promise<HeadlessDocument>,
  options: { readonly disposeFailed: (error: unknown) => void },
): Effect.Effect<HeadlessDocument, PdfLoadError, Scope.Scope> {
  const dispose = (document: HeadlessDocument): PromiseLike<void> =>
    document[Symbol.asyncDispose]().then(undefined, options.disposeFailed);
  return Effect.acquireRelease(
    Effect.callback<HeadlessDocument, PdfLoadError>((resume, signal) => {
      load(signal).then(
        (document) => {
          if (signal.aborted) void dispose(document);
          else resume(Effect.succeed(document));
        },
        (cause: unknown) =>
          resume(
            Effect.fail(
              isPdfLoadError(cause)
                ? cause
                : PdfLoadError.make({ reason: "invalid", cause }),
            ),
          ),
      );
    }),
    (document) => Effect.promise(() => dispose(document)),
    { interruptible: true },
  );
}
