import { Context, Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import type { RequiredPackDamaged } from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
import {
  requiredEntry,
  requiredEntryText,
} from "@zotlit/plugin-services/obsidian/managed-binary/required-entry.ts";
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
      const worker = requiredEntry(required, {
        source: workerScript,
        label: "citation engine worker",
        logCategory: ["citation-engine"],
      });
      const engine = yield* makeCitationEngine({
        workerSource: Effect.map(worker, ({ bytes }) => bytes),
        packedModule: requiredEntryText(required, {
          name: "citeproc",
          label: "citation module",
          logCategory: ["citation-engine"],
        }),
        idleTimeToLive,
      });
      return CitationEngine.of(engine);
    }).pipe(withLogCategory("citation-engine")),
  );
