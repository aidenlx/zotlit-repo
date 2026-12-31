import type { ReaderConnectionState } from "#obsidian/reader-connection/service.ts";

import type { ExcerptEngine } from "./renderer.ts";

export type MissingReader = Exclude<
  ReaderConnectionState,
  { status: "connected" }
>;

export type ExcerptEngineChoice =
  | { readonly kind: "engine"; readonly engine: ExcerptEngine }
  | { readonly kind: "unavailable"; readonly reader: MissingReader };

export function excerptEngine(
  state: ReaderConnectionState,
): ExcerptEngineChoice {
  if (state.status !== "connected")
    return { kind: "unavailable", reader: state };
  const { api } = state;
  return {
    kind: "engine",
    engine: {
      id: `zotlit-reader:${api.pdfjsBuild}`,
      load: (source, options) => api.loadDocument(source, options),
    },
  };
}
