import { getFrontMatterInfo, parseYaml } from "obsidian";

import type { NoteTemplateContext } from "@zotlit/db";
import type { ResolvedProfile } from "@zotlit/notes/obsidian/profile/bindings.ts";
import type { ResolvedLiteratureNoteTemplate } from "@zotlit/notes/obsidian/template/service.ts";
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

export function previewBaseline(source: string | null) {
  const info = source === null ? null : getFrontMatterInfo(source);
  const current: unknown = info?.exists ? parseYaml(info.frontmatter) : {};
  const frontmatter: Record<string, unknown> =
    current !== null && typeof current === "object" && !Array.isArray(current)
      ? { ...current }
      : {};
  return {
    frontmatter,
    body: source === null ? null : source.slice(info!.contentStart),
  };
}

export function previewUpdatedBody(
  body: string,
  document: Pick<
    ResolvedLiteratureNoteTemplate,
    "hasManagedBlock" | "renderForUpdate"
  >,
  context: NoteTemplateContext,
): { body: string; managed: string | null } {
  let managed: string | null = null;
  if (!document.hasManagedBlock) return { body, managed };
  const { content } = replaceManagedRegion(body, () => {
    managed = document.renderForUpdate(context)!;
    return managed;
  });
  return { body: content, managed };
}
