// PROTOTYPE. One layer for the variant of this build.
import { Effect, Layer } from "effect";

import { layerSliceCloud } from "./cloud-slice.ts";
import { attach, prepare } from "./variant-a.ts";

import {
  layerPrefsPaneEvents,
  PrefsPaneEvents,
} from "#kit/prefs-pane-events.ts";

/** The build replaces variant-a.ts with the variant of ZOTLIT_PREFS_VARIANT. */
export const layerSlicePane = (rootURI: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const panes = yield* PrefsPaneEvents;
      yield* prepare(rootURI);
      yield* panes.each(attach);
    }),
  ).pipe(Layer.provide(Layer.merge(layerPrefsPaneEvents, layerSliceCloud)));
