import { Context } from "effect";

import { layerPackBinary } from "@zotlit/plugin-services/obsidian/managed-binary/pack-binary.ts";
import type {
  PackBinary,
  PackBinaryApi,
} from "@zotlit/plugin-services/obsidian/managed-binary/pack-binary.ts";
import type {
  PackBinaryRefusal,
  PackBinaryStatus,
} from "@zotlit/resource-pack/status.ts";

import type { ExportEngine } from "./engine.ts";
import { PandocExportEngine } from "./engine.ts";

import { startPandocWorker } from "#core/pandoc/worker-host.ts";

export type PandocEngineStatus = PackBinaryStatus | null;

export const engineRefusal = (
  status: PandocEngineStatus,
): PackBinaryRefusal | null =>
  status === null || status.kind === "ready" ? null : status;

export const PANDOC_ENGINE: PackBinary<ExportEngine> = {
  id: "pandoc-engine",
  label: "Pandoc engine",
  logCategory: ["pandoc", "engine"],
  companions: ["pandoc-export-worker"],
  createEngine: async (binary, script) =>
    new PandocExportEngine(await startPandocWorker({ binary, script })),
};

export class PandocEngine extends Context.Service<
  PandocEngine,
  PackBinaryApi<ExportEngine>
>()("zotlit/pandoc/PandocEngine") {}

export const layerPandocEngine = layerPackBinary(PandocEngine, PANDOC_ENGINE);
