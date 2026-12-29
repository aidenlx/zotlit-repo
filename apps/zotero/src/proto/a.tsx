import type { PrefsPane } from "#kit/prefs-pane-events.ts";
// PROTOTYPE A. Preact draws HTML in the fragment, from the plugin sandbox.
import type { PluginPrefKey } from "#types/prefs.ts";
import { Effect } from "effect";
import { render } from "preact";
import { useEffect, useState } from "preact/hooks";

import type { SliceApi } from "./slice-api.ts";
import { makeSliceApi } from "./slice-api.ts";
import { SliceView } from "./slice.tsx";
import type { SliceState } from "./status.ts";
import "./styles.css";

function usePref(api: SliceApi, key: PluginPrefKey) {
  const [value, setValue] = useState(() => api.read(key));
  useEffect(() => api.onPref(key, setValue), [api, key]);
  return value;
}

function Slice({ api }: { api: SliceApi }) {
  const [cloud, setCloud] = useState<SliceState>("idle");
  useEffect(() => api.onCloud(setCloud), [api]);
  return (
    <SliceView
      paneType={usePref(api, "extensions.zotlit.pane-type")}
      notify={usePref(api, "extensions.zotlit.notify")}
      notifyUrl={usePref(api, "extensions.zotlit.notify-url")}
      cloud={cloud}
      set={api.set}
      useCloud={api.useCloud}
    />
  );
}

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
          <Slice api={api} />
        </>,
        root,
      ),
    ),
    () => Effect.sync(() => render(null, root)),
  );
});
