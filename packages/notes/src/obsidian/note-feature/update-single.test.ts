import type { App } from "obsidian";
import { expect, it } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { objectContaining } from "@zotlit/shared/__fixtures__/matchers";

import type { NoteOperationDiagnostic } from "./types.ts";
import { createNoteToast, updateNoteToast } from "./update-single.ts";

const stamp = "Reading log (rEadInGpRof1)";
const unknownProfile: NoteOperationDiagnostic = {
  code: "unknown-literature-note-profile",
  hint: "",
  recovery: { action: "switch-profile" },
  stamp,
  path: "Paper.md",
};
const oldTemplates: NoteOperationDiagnostic = {
  code: "literature-note-template-conversion-required",
  hint: "",
  profileId: "rEadInGpRof1" as ProfileId,
};

it.each([
  {
    host: "repairs the note",
    app: stubService<App>("App", {}),
    profile: objectContaining({
      title: m.notice_literature_note_profile_unknown({ stamp }),
    }),
    templates: m.notice_literature_note_template_conversion_required(),
  },
  {
    host: "has no command for the repair",
    app: undefined,
    profile: m.notice_literature_note_profile_unknown_needs_computer({ stamp }),
    templates: m.notice_literature_note_template_conversion_needs_computer(),
  },
])(
  "tells how to repair a refused note on a host that $host",
  ({ app, profile, templates }) => {
    const update = (diagnostic: NoteOperationDiagnostic) =>
      updateNoteToast("full", { app }).success({
        bodyUpdated: false,
        duplicateRegionCount: 0,
        diagnostic,
      });
    const create = (diagnostic: NoteOperationDiagnostic) =>
      createNoteToast({ app }).success({ outcome: "refused", diagnostic });

    expect([update(unknownProfile), update(oldTemplates)]).toEqual([
      profile,
      templates,
    ]);
    expect([create(unknownProfile), create(oldTemplates)]).toEqual([
      profile,
      templates,
    ]);
  },
);
