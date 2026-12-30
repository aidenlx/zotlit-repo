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
import { createExportEngine } from "./engine.ts";

export type PandocEngineStatus = PackBinaryStatus | null;

export const engineRefusal = (
  status: PandocEngineStatus,
): PackBinaryRefusal | null =>
  status === null || status.kind === "ready" ? null : status;

export const PANDOC_ENGINE: PackBinary<ExportEngine> = {
  id: "pandoc-engine",
  label: "Pandoc engine",
  logCategory: ["pandoc", "engine"],
  createEngine: createExportEngine,
};

export class PandocEngine extends Context.Service<
  PandocEngine,
  PackBinaryApi<ExportEngine>
>()("zotlit/pandoc/PandocEngine") {}

export const layerPandocEngine = layerPackBinary(PandocEngine, PANDOC_ENGINE);
