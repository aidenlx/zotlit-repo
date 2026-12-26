import { Effect, Layer } from "effect";

import { formatSyncTime, statusText } from "./status.ts";
import { LibrarySource } from "./tag.ts";

import { SearchComponent } from "#obsidian/item-lookup/search-component.ts";

export const layerLibrarySourceSearchComponent = Layer.effect(
  SearchComponent,
  Effect.map(LibrarySource, (source) =>
    SearchComponent.of({
      missing: Effect.map(source.view, ({ status }) =>
        status.kind === "pack-damaged"
          ? {
              component: "sqlite-engine" as const,
              cause: {
                kind: "failed" as const,
                detail: statusText(status, formatSyncTime),
              },
            }
          : null,
      ).pipe(Effect.withSpan("SearchComponent.missing")),
      changes: source.viewChanges,
    }),
  ),
);
