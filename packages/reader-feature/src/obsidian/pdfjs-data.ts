import { Effect, SubscriptionRef } from "effect";

import type { PdfjsDataSource } from "@zotlit/pdf-reader";
import { readPdfjsPack } from "@zotlit/pdf-reader/obsidian";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { CorePackDamaged } from "@zotlit/plugin-services/obsidian/managed-binary/core-entry.ts";
import type { CorePackPorts } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";

/** The PDF.js data from the core Resource Pack, read at the first PDF that the Reader opens. */
export function packPdfjsData(
  core: Pick<CorePackPorts, "locate" | "damaged">,
  pins: PackPins,
  { runPromise }: Pick<EffectBridge, "runPromise">,
): PdfjsDataSource {
  const read = Effect.gen(function* () {
    const location = yield* core.locate;
    const answer = location
      ? yield* Effect.promise(() => readPdfjsPack(location.url, pins))
      : { ok: false as const, failure: { kind: "pack-absent" as const } };
    if (answer.ok) return answer.data;
    yield* Effect.logWarning("The Resource Pack gave no PDF.js data").pipe(
      Effect.annotateLogs({ failure: answer.failure }),
      withLogCategory("pdf-reader", "engine"),
    );
    yield* SubscriptionRef.set(core.damaged, true);
    return yield* CorePackDamaged.make({ label: "PDF.js data" });
  });
  return { read: () => runPromise(read) };
}
