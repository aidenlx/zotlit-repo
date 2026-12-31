import type {
  TemplateDataLoader,
  TemplateDataServices,
} from "#obsidian/template/data.ts";
import type { Context } from "effect";
import { Effect, Schema } from "effect";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";

import {
  readCitationData,
  readTemplateData,
  TemplateDataError,
  withSettings,
} from "#obsidian/template/data.ts";

export function bindTemplateData(
  bridge: Pick<EffectBridge, "runPromise">,
  context: Context.Context<TemplateDataServices>,
): TemplateDataLoader {
  const run = <A>(
    effect: Effect.Effect<A, TemplateDataError, TemplateDataServices>,
  ) =>
    bridge
      .runPromise(Effect.provideContext(effect, context))
      .catch((error: unknown) => {
        throw Schema.is(TemplateDataError)(error) ? error.cause : error;
      });
  return {
    load: (indexedKey, root, options) => {
      const read = readTemplateData(indexedKey, root);
      return run(
        options?.settings === undefined
          ? read
          : read.pipe(withSettings(options.settings)),
      );
    },
    loadCitation: (selector, variant) =>
      run(readCitationData(selector, variant)),
  };
}
