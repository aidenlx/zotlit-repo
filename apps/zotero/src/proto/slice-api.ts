import type { PrefValue } from "#kit/prefs.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import { Effect, FiberSet, Stream, SubscriptionRef } from "effect";

import { SliceCloud } from "./cloud-slice.ts";
// PROTOTYPE. The plain functions between the Effect services and a Preact tree.
import type { SliceState } from "./status.ts";

import { CompanionPrefs } from "#prefs/index.ts";

export interface SliceApi {
  readonly read: (key: PluginPrefKey) => unknown;
  readonly set: (key: PluginPrefKey, value: PrefValue) => void;
  readonly onPref: (
    key: PluginPrefKey,
    listener: (value: unknown) => void,
  ) => () => void;
  readonly onCloud: (listener: (state: SliceState) => void) => () => void;
  readonly useCloud: () => void;
}

/** The API of one pane. Its fibers end with the scope of the pane. */
export const makeSliceApi = Effect.gen(function* () {
  const prefs = yield* CompanionPrefs;
  const cloud = yield* SliceCloud;
  const run = yield* FiberSet.makeRuntime();
  const listen = <A>(
    stream: Stream.Stream<A>,
    listener: (value: A) => void,
  ) => {
    const fiber = run(
      Stream.runForEach(stream, (value) => Effect.sync(() => listener(value))),
    );
    return () => fiber.interruptUnsafe();
  };
  const api: SliceApi = {
    read: prefs.read,
    set: (key, value) => void run(prefs.set(key, value)),
    onPref: (key, listener) => listen(prefs.changes(key), listener),
    onCloud: (listener) =>
      listen(SubscriptionRef.changes(cloud.state), listener),
    useCloud: () => void run(cloud.use),
  };
  return api;
});
