import { Effect } from "effect";

import { logServices, withLogCategory } from "#effect-log.ts";

export type ClipboardRepresentation = "rich" | "text";

export interface RichClipboardPayload {
  html: string;
  text: string;
}

/**
 * Writes both representations in one item, and the paste target chooses.
 * Returns the representation that was written, so that the caller can tell the
 * user whether the formatting reached the clipboard.
 */
export async function writeClipboardRichText(
  payload: RichClipboardPayload | Promise<RichClipboardPayload>,
): Promise<ClipboardRepresentation> {
  const blob = (type: "text/html" | "text/plain", content: string) =>
    new Blob([content], { type });
  try {
    await navigator.clipboard.write([
      new ClipboardItem(
        payload instanceof Promise
          ? {
              "text/html": payload.then(({ html }) => blob("text/html", html)),
              "text/plain": payload.then(({ text }) =>
                blob("text/plain", text),
              ),
            }
          : {
              "text/html": blob("text/html", payload.html),
              "text/plain": blob("text/plain", payload.text),
            },
      ),
    ]);
    return "rich";
  } catch (error) {
    Effect.runSyncWith(logServices)(
      Effect.logWarning(
        "The rich clipboard write did not land; writing text",
      ).pipe(
        Effect.annotateLogs({
          error,
        }),
        withLogCategory("clipboard"),
      ),
    );
    await navigator.clipboard.writeText((await payload).text);
    return "text";
  }
}
