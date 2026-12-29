import type { PluginPrefKey } from "#types/prefs.ts";
import { useEffect, useState } from "preact/hooks";

import type { SliceApi } from "./slice-api.ts";
// PROTOTYPE. The slice of the pane as a Preact tree, used by A and B.
import type { SliceState } from "./status.ts";
import { statusMessage } from "./status.ts";

const PANE_TYPES = ["active", "tab", "split", "window"] as const;

function usePref(api: SliceApi, key: PluginPrefKey) {
  const [value, setValue] = useState(() => api.read(key));
  useEffect(() => api.onPref(key, setValue), [api, key]);
  return value;
}

function useCloudState(api: SliceApi) {
  const [state, setState] = useState<SliceState>("idle");
  useEffect(() => api.onCloud(setState), [api]);
  return state;
}

export function SliceSections({ api }: { api: SliceApi }) {
  const paneType = usePref(api, "extensions.zotlit.pane-type");
  const notify = usePref(api, "extensions.zotlit.notify");
  const notifyUrl = usePref(api, "extensions.zotlit.notify-url");
  const cloud = useCloudState(api);
  const status = statusMessage(cloud);
  return (
    <>
      <section class="zl-section">
        <h2 data-l10n-id="zotlit-prefs-open-section" />
        <div class="zl-row">
          <label for="zotlit-pane-type" data-l10n-id="zotlit-prefs-pane-type" />
          <select
            id="zotlit-pane-type"
            aria-describedby="zotlit-pane-type-note"
            data-search-strings={PANE_TYPES.map(
              (type) => `zotlit-prefs-pane-type-${type}`,
            ).join()}
            value={String(paneType)}
            onChange={(event) =>
              api.set("extensions.zotlit.pane-type", event.currentTarget.value)
            }
          >
            {PANE_TYPES.map((type) => (
              <option
                key={type}
                value={type}
                data-l10n-id={`zotlit-prefs-pane-type-${type}`}
              />
            ))}
          </select>
        </div>
        <p
          id="zotlit-pane-type-note"
          data-l10n-id="zotlit-prefs-pane-type-description"
        />
      </section>
      <section class="zl-section">
        <h2 data-l10n-id="zotlit-prefs-notify-section" />
        <div class="zl-check">
          <input
            id="zotlit-notify"
            type="checkbox"
            aria-describedby="zotlit-notify-note"
            checked={notify === true}
            onChange={(event) =>
              api.set("extensions.zotlit.notify", event.currentTarget.checked)
            }
          />
          <label
            for="zotlit-notify"
            data-l10n-id="zotlit-proto-notify-enable"
          />
        </div>
        <p
          id="zotlit-notify-note"
          data-l10n-id="zotlit-prefs-notify-description"
        />
        <div class="zl-row">
          <label
            for="zotlit-notify-url"
            data-l10n-id="zotlit-prefs-notify-url"
          />
          <input
            id="zotlit-notify-url"
            type="text"
            value={String(notifyUrl)}
            onInput={(event) =>
              api.set("extensions.zotlit.notify-url", event.currentTarget.value)
            }
          />
        </div>
      </section>
      <section class="zl-section">
        <h2 data-l10n-id="zotlit-prefs-cloud-section" />
        <button
          id="zotlit-cloud-use"
          type="button"
          data-l10n-id="zotlit-proto-cloud-use"
          onClick={api.useCloud}
        />
        <p
          id="zotlit-cloud-status"
          role="status"
          data-l10n-id={status?.id}
          data-l10n-args={status?.args}
        />
        {/* Probe: a render removes this element while the search of Zotero has moved it. */}
        {cloud === "ready" && (
          <span id="zotlit-probe" data-search-strings-raw="zlprobe">
            note
          </span>
        )}
      </section>
    </>
  );
}
