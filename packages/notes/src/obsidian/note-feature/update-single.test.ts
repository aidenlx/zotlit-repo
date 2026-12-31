import type { App } from "obsidian";
import { expect, it, vi } from "vitest";

import { noticeContentOf } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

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
    host: "with the Template Workbench",
    workbench: true,
    templates: m.notice_literature_note_template_conversion_required(),
  },
  {
    host: "without the Template Workbench",
    workbench: false,
    templates: m.notice_literature_note_template_conversion_needs_computer(),
  },
])(
  "offers to switch the profile of a refused note, and tells how to convert old templates, on a host $host",
  ({ workbench, templates }) => {
    const trigger = vi.fn();
    const app = stubService<App>("App", {
      workspace: stubService<App["workspace"]>("Workspace", { trigger }),
    });
    const ports = { app, recoveryApp: workbench ? app : undefined };
    const update = (diagnostic: NoteOperationDiagnostic) =>
      updateNoteToast("full", ports).success({
        bodyUpdated: false,
        duplicateRegionCount: 0,
        diagnostic,
      });
    const create = (diagnostic: NoteOperationDiagnostic) =>
      createNoteToast(ports).success({ outcome: "refused", diagnostic });

    for (const refused of [update, create]) {
      noticeContentOf(refused(unknownProfile)).actions?.[0]?.run();
      expect(trigger).toHaveBeenLastCalledWith("zotlit:switch-profile", {
        path: "Paper.md",
      });
      expect(refused(oldTemplates)).toEqual(templates);
    }
    expect(trigger).toHaveBeenCalledTimes(2);
  },
);
