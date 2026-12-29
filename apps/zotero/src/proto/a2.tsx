// PROTOTYPE A2. As A, with @effect/atom-react in place of the hooks of slice.tsx.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import { RegistryProvider, useAtomValue } from "@effect/atom-react";
import { Effect, FiberSet, SubscriptionRef } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { render } from "preact";

import { SliceCloud } from "./cloud-slice.ts";
import { statusMessage } from "./status.ts";

import { CompanionPrefs } from "#prefs/index.ts";

const PANE_TYPES = ["active", "tab", "split", "window"] as const;

export const attachA2 = Effect.fnUntraced(function* ({ root }: PrefsPane) {
  const prefs = yield* CompanionPrefs;
  const cloud = yield* SliceCloud;
  const run = yield* FiberSet.makeRuntime();
  const prefAtom = (key: PluginPrefKey) =>
    Atom.make(prefs.changes(key), { initialValue: prefs.read(key) });
  const atoms = {
    paneType: prefAtom("extensions.zotlit.pane-type"),
    notify: prefAtom("extensions.zotlit.notify"),
    url: prefAtom("extensions.zotlit.notify-url"),
    cloud: Atom.make(SubscriptionRef.changes(cloud.state)),
  };
  function Pane() {
    const paneType = AsyncResult.getOrThrow(useAtomValue(atoms.paneType));
    const notify = AsyncResult.getOrThrow(useAtomValue(atoms.notify));
    const url = AsyncResult.getOrThrow(useAtomValue(atoms.url));
    const state = AsyncResult.getOrElse(
      useAtomValue(atoms.cloud),
      () => "idle" as const,
    );
    const status = statusMessage(state);
    return (
      <>
        <section class="zl-section">
          <h2 data-l10n-id="zotlit-prefs-open-section" />
          <div class="zl-row">
            <label
              for="zotlit-pane-type"
              data-l10n-id="zotlit-prefs-pane-type"
            />
            <select
              id="zotlit-pane-type"
              value={String(paneType)}
              onChange={(e) =>
                run(
                  prefs.set(
                    "extensions.zotlit.pane-type",
                    e.currentTarget.value,
                  ),
                )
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
        </section>
        <section class="zl-section">
          <h2 data-l10n-id="zotlit-prefs-notify-section" />
          <div class="zl-check">
            <input
              id="zotlit-notify"
              type="checkbox"
              checked={notify === true}
              onChange={(e) =>
                run(
                  prefs.set(
                    "extensions.zotlit.notify",
                    e.currentTarget.checked,
                  ),
                )
              }
            />
            <label
              for="zotlit-notify"
              data-l10n-id="zotlit-proto-notify-enable"
            />
          </div>
          <div class="zl-row">
            <label
              for="zotlit-notify-url"
              data-l10n-id="zotlit-prefs-notify-url"
            />
            <input
              id="zotlit-notify-url"
              type="text"
              value={String(url)}
              onInput={(e) =>
                run(
                  prefs.set(
                    "extensions.zotlit.notify-url",
                    e.currentTarget.value,
                  ),
                )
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
            onClick={() => run(cloud.use)}
          />
          <p
            id="zotlit-cloud-status"
            role="status"
            data-l10n-id={status?.id}
            data-l10n-args={status?.args}
          />
        </section>
      </>
    );
  }
  const heading = root.querySelector("h1")?.textContent;
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      render(
        <RegistryProvider>
          <h1>{heading}</h1>
          <link rel="localization" href="zotlit.ftl" />
          <Pane />
        </RegistryProvider>,
        root,
      ),
    ),
    () => Effect.sync(() => render(null, root)),
  );
});
