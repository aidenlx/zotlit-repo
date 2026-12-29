// PROTOTYPE C (and X, the same slice in XUL). Zotero binds the prefs; this binds the Cloud action.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import { Effect } from "effect";

import { makeSliceApi } from "./slice-api.ts";
import { statusMessage } from "./status.ts";

export const attachC =
  (clickEvent: "click" | "command") =>
  ({ window }: PrefsPane) =>
    Effect.gen(function* () {
      const api = yield* makeSliceApi;
      const button = window.document.getElementById("zotlit-cloud-use")!;
      const text = window.document.getElementById("zotlit-cloud-status")!;
      const onClick = () => api.useCloud();
      api.onCloud((state) => {
        const message = statusMessage(state);
        if (!message) return;
        if (message.args) text.setAttribute("data-l10n-args", message.args);
        else text.removeAttribute("data-l10n-args");
        text.setAttribute("data-l10n-id", message.id);
      });
      yield* Effect.acquireRelease(
        Effect.sync(() => button.addEventListener(clickEvent, onClick)),
        () =>
          Effect.sync(() => button.removeEventListener(clickEvent, onClick)),
      );
    });
