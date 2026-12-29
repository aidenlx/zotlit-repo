// PROTOTYPE A. Preact draws HTML in the fragment, from the plugin sandbox.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import { Effect } from "effect";
import { render } from "preact";

import { makeSliceApi } from "./slice-api.ts";
import { SliceSections } from "./slice.tsx";

export const attachA = Effect.fnUntraced(function* ({ root }: PrefsPane) {
  const api = yield* makeSliceApi;
  const heading = root.querySelector("h1")?.textContent;
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      render(
        <>
          {/* Zotero put this h1 here. Preact adopts it, so the sections are its siblings. */}
          <h1>{heading}</h1>
          <link rel="localization" href="zotlit.ftl" />
          <SliceSections api={api} />
        </>,
        root,
      ),
    ),
    () => Effect.sync(() => render(null, root)),
  );
});
