import { Effect } from "effect";
import type { TFile } from "obsidian";

import { MetadataCache } from "@zotlit/obsidian-kit/obsidian-metadata-cache.ts";
import type {
  ViewRegistryHandle,
  ViewServices,
} from "@zotlit/obsidian-kit/view-atoms.ts";
import type { ViewRun } from "@zotlit/obsidian-kit/view-runner.ts";
import { inFlightSlot, latestSlot } from "@zotlit/obsidian-kit/view-runner.ts";
import { itemKeyFromFrontmatter } from "@zotlit/plugin-services/obsidian/note-index/parse.ts";

import { profileOfFile } from "./atoms.ts";
import type {
  OriginatingNoteUpdateError,
  OriginatingNoteUpdateOutcome,
} from "./feedback.ts";
import type { TemplateWorkbenchModel } from "./model.ts";

export function originatingNoteActions({
  run,
  registry,
  model,
  template,
  update,
}: {
  run: ViewRun;
  registry: ViewRegistryHandle;
  model: Pick<TemplateWorkbenchModel, "origin" | "updating">;
  template: () => TFile | null;
  update: Effect.Effect<
    OriginatingNoteUpdateOutcome,
    OriginatingNoteUpdateError,
    ViewServices
  >;
}) {
  const origins = latestSlot(run);
  const updates = inFlightSlot(run, update, (): void =>
    registry.set(model.updating, updates.running()),
  );
  function bind(file: TFile | null) {
    return origins.join(
      Effect.gen(function* () {
        const fileCache = file
          ? yield* MetadataCache.use((metadata) => metadata.fileCache(file))
          : null;
        const indexedKey = file && itemKeyFromFrontmatter(fileCache);
        const resolved = file ? yield* profileOfFile(file) : null;
        registry.set(
          model.origin,
          file && indexedKey && resolved?.ok
            ? {
                file,
                indexedKey,
                template: template(),
                profile: resolved.profile.selector,
              }
            : null,
        );
        return file && (!indexedKey || !resolved?.ok) ? file.basename : null;
      }),
      null,
    );
  }
  return { bind, updates };
}
