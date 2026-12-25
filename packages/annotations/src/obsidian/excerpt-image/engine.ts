import type { ReaderConnectionState } from "#obsidian/reader-connection/service.ts";

import type { ExcerptEngine } from "./renderer.ts";

export const NO_READER_ENGINE_ID = "no-reader";

export type MissingReader = Exclude<
  ReaderConnectionState,
  { status: "connected" }
>;

export type ExcerptEngineChoice =
  | { readonly kind: "engine"; readonly engine: ExcerptEngine }
  | { readonly kind: "unavailable"; readonly reader: MissingReader };

export function readerEngineId(pdfjsBuild: string): string {
  return `zotlit-reader:${pdfjsBuild}`;
}

export function excerptEngine(
  state: ReaderConnectionState,
): ExcerptEngineChoice {
  if (state.status !== "connected")
    return { kind: "unavailable", reader: state };
  const { api } = state;
  return {
    kind: "engine",
    engine: {
      id: readerEngineId(api.pdfjsBuild),
      load: (source, options) => api.loadDocument(source, options),
    },
  };
}

export function excerptEngineId(choice: ExcerptEngineChoice): string {
  return choice.kind === "engine" ? choice.engine.id : NO_READER_ENGINE_ID;
}
