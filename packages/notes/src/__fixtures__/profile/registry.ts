import { Effect } from "effect";

import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";

import { compiledTemplates } from "#__fixtures__/compiled-templates.ts";
import type { ProfileRegistry } from "#obsidian/profile/service.ts";

export const profileRegistry = (
  found: Partial<ProfileRegistry> = {},
): ProfileRegistry => ({
  profiles: [],
  diagnostics: [],
  defaultDocument: undefined,
  defaultDocumentPath: "templates/zotlit-profile.default.md",
  defaultExcluded: false,
  compiled: compiledTemplates(),
  ...found,
});

/** The load and the reads of a Profile service that has read the Profiles. */
export function profilesReady(found?: Partial<ProfileRegistry>) {
  const value = profileRegistry(found);
  return {
    ...fixedLoad({ state: "ready", value }),
    profiles: Effect.succeed(value.profiles),
    diagnostics: Effect.succeed(value.diagnostics),
    defaultDocumentPath: Effect.succeed(value.defaultDocumentPath),
  };
}
