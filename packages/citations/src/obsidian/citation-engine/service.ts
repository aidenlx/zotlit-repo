import { Context, Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { RequiredPackDamaged } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import { requiredEntry } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

import type { CitationEngineApi, CitationEngineOptions } from "./engine.ts";
import { makeCitationEngine } from "./engine.ts";

export class CitationEngine extends Context.Service<
  CitationEngine,
  CitationEngineApi<RequiredPackDamaged>
>()("zotlit/citation-engine/CitationEngine") {}

export const layerCitationEngine = (
  workerScript: PackScript,
  { idleTimeToLive }: Pick<CitationEngineOptions<never>, "idleTimeToLive">,
) =>
  Layer.effect(
    CitationEngine,
    Effect.gen(function* () {
      const { required } = yield* ResourcePackPlatform;
      const bytesOf = (source: string | PackScript, label: string) =>
        Effect.map(
          requiredEntry(required, {
            source,
            label,
            logCategory: ["citation-engine"],
          }),
          ({ bytes }) => bytes,
        );
      const engine = yield* makeCitationEngine({
        workerSource: bytesOf(workerScript, "citation engine worker"),
        module: bytesOf("citeproc", "citation module"),
        idleTimeToLive,
      });
      return CitationEngine.of(engine);
    }).pipe(withLogCategory("citation-engine")),
  );
