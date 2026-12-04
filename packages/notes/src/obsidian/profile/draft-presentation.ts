import * as m from "@zotlit/plugin-messages/messages.ts";

import type { PreparedProfileCreation } from "./service.ts";

export function profileDraftStatus(
  constraint: PreparedProfileCreation["constraint"],
  {
    nameEdited,
    saving,
    previewProblem,
  }: { nameEdited: boolean; saving: boolean; previewProblem?: string },
) {
  const message = constraint?.message ?? previewProblem ?? "";
  return {
    message,
    tone: constraint && nameEdited ? ("error" as const) : ("muted" as const),
    disabled: saving || !!message,
  };
}

export function profileInheritance(
  fields: PreparedProfileCreation["inherited"],
) {
  const labels = {
    folder: m.settings_profile_folder_name(),
    citationStyle: m.settings_profile_citation_style_name(),
    look: m.settings_profile_look_name(),
  };
  return fields.length > 0
    ? m.settings_profile_inheritance({
        values: fields.map((key) => labels[key]).join(", "),
      })
    : "";
}
