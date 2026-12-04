import { Effect, Layer } from "effect";

import { LibrarySource } from "./tag.ts";

import { SearchComponent } from "#obsidian/item-lookup/search-component.ts";

export const layerLibrarySourceSearchComponent = Layer.effect(
  SearchComponent,
  Effect.map(LibrarySource, (source) =>
    SearchComponent.of({
      missing: Effect.map(source.view, ({ status }) =>
        status.kind === "pack"
          ? { component: "sqlite-engine" as const, cause: status.refusal }
          : null,
      ).pipe(Effect.withSpan("SearchComponent.missing")),
      changes: source.viewChanges,
    }),
  ),
);
