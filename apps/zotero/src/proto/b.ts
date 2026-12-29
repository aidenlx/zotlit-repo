// PROTOTYPE B. An iframe with a chrome:// page of the add-on.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import { Effect } from "effect";

import type { PageHost } from "./b-page.tsx";
import { makeSliceApi } from "./slice-api.ts";

export const PAGE_URL = "chrome://zotlit/content/prefs.html";

export const attachB = Effect.fnUntraced(function* ({ root }: PrefsPane) {
  const api = yield* makeSliceApi;
  const frame = root.querySelector("iframe");
  if (!frame) return yield* Effect.logError("the pane has no iframe");
  const host: PageHost = {
    api,
    onHeight: (height) => {
      frame.style.height = `${height}px`;
    },
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      Object.assign(frame, { zotlitHost: host });
      frame.src = PAGE_URL;
    }),
    () => Effect.sync(() => frame.remove()),
  );
});
