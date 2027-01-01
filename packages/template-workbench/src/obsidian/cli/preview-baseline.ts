import { getFrontMatterInfo, parseYaml } from "obsidian";

import type { ResolvedProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import { joinNotePath, resolveNoteRelPath } from "@zotlit/templates";
import { replaceManagedRegion } from "@zotlit/templates/obsidian";

export function plannedNotePath(
  profile: Pick<ResolvedProfile, "bindings">,
  noteName: string | null,
): string | undefined {
  const relPath = resolveNoteRelPath(noteName);
  return relPath === null
    ? undefined
    : joinNotePath(profile.bindings["note.literature-folder"], relPath);
}

export function previewBaseline(
  source: string | null,
  created: string,
  managed: string | null,
) {
  const info = source === null ? null : getFrontMatterInfo(source);
  const current: unknown = info?.exists ? parseYaml(info.frontmatter) : {};
  const frontmatter: Record<string, unknown> =
    current !== null && typeof current === "object" && !Array.isArray(current)
      ? { ...current }
      : {};
  const body = source === null ? created : source.slice(info!.contentStart);
  return {
    frontmatter,
    body:
      managed === null
        ? body
        : replaceManagedRegion(body, () => managed).content,
  };
}
