// PROTOTYPE A2. As A, with @effect/atom-react in place of the hooks.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import { RegistryProvider, useAtomValue } from "@effect/atom-react";
import { Effect, FiberSet, SubscriptionRef } from "effect";
import { AsyncResult, Atom } from "effect/reactivity";
import { render } from "preact";

import { SliceCloud } from "./cloud-slice.ts";
import { SliceView } from "./slice.tsx";

import { CompanionPrefs } from "#prefs/index.ts";

import "./styles.css";

export const attachA2 = Effect.fnUntraced(function* ({ root }: PrefsPane) {
  const prefs = yield* CompanionPrefs;
  const cloud = yield* SliceCloud;
  const run = yield* FiberSet.makeRuntime();
  const prefAtom = (key: PluginPrefKey) =>
    Atom.make(prefs.changes(key), { initialValue: prefs.read(key) });
  const paneType = prefAtom("extensions.zotlit.pane-type");
  const notify = prefAtom("extensions.zotlit.notify");
  const notifyUrl = prefAtom("extensions.zotlit.notify-url");
  const state = Atom.make(SubscriptionRef.changes(cloud.state));
  const Slice = () => (
    <SliceView
      paneType={AsyncResult.getOrThrow(useAtomValue(paneType))}
      notify={AsyncResult.getOrThrow(useAtomValue(notify))}
      notifyUrl={AsyncResult.getOrThrow(useAtomValue(notifyUrl))}
      cloud={AsyncResult.getOrElse(useAtomValue(state), () => "idle" as const)}
      set={(key, value) => void run(prefs.set(key, value))}
      useCloud={() => void run(cloud.use)}
    />
  );
  const heading = root.querySelector("h1")?.textContent;
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      render(
        <RegistryProvider>
          <h1>{heading}</h1>
          <link rel="localization" href="zotlit.ftl" />
          <Slice />
        </RegistryProvider>,
        root,
      ),
    ),
    () => Effect.sync(() => render(null, root)),
  );
});
