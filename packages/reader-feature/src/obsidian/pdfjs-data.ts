import { Effect, SubscriptionRef } from "effect";

import type { PdfjsDataSource } from "@zotlit/pdf-reader";
import { readPdfjsPack } from "@zotlit/pdf-reader/obsidian";
import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import type { RequiredPackPorts } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { RequiredPackDamaged } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import type { PackPins } from "@zotlit/resource-pack/pins.ts";

export function packPdfjsData(
  required: Pick<RequiredPackPorts, "name" | "locate" | "open" | "damaged">,
  pins: PackPins,
  { runPromise }: Pick<EffectBridge, "runPromise">,
): PdfjsDataSource {
  const read = Effect.gen(function* () {
    const location = yield* required.locate;
    const answer = location
      ? yield* Effect.promise(() =>
          readPdfjsPack(required.open(location.path), pins),
        )
      : { ok: false as const, failure: { kind: "pack-absent" as const } };
    if (answer.ok) return answer.data;
    yield* Effect.logWarning("The Reader Pack gave no PDF.js data").pipe(
      Effect.annotateLogs({ failure: answer.failure }),
      withLogCategory("pdf-reader", "engine"),
    );
    yield* SubscriptionRef.set(required.damaged, true);
    return yield* RequiredPackDamaged.make({
      pack: required.name,
      label: "PDF.js data",
    });
  });
  return { read: () => runPromise(read) };
}
