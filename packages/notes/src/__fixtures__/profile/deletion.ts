import type { ProfileDeletionPlan } from "#obsidian/profile/service.ts";
import { TFile } from "obsidian";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { profileReader } from "#__fixtures__/profile/reader.ts";
import { defaults } from "#__fixtures__/settings.ts";

const books = "Bk3Qn7XvT2Lp" as ProfileId;
export const papers = "Rz9Wm4YfH6Kd" as ProfileId;
export function deletionPlan(used = false): ProfileDeletionPlan {
  const reader = profileReader({
    ...defaults,
    profiles: [
      {
        id: papers,
        label: "Papers",
        bindings: {
          "note.literature-folder": "Books",
          "note.import-folder": "Imports",
        },
      },
    ],
  });
  const literature = new TFile();
  literature.path = "Books/My title.md";
  literature.name = "My title.md";
  const imported = new TFile();
  imported.path = "Imports/Child.md";
  imported.name = "Child.md";
  return {
    source: {
      id: books,
      label: "Books",
      document: "zotlit-profile.books.md",
      path: "templates/zotlit-profile.books.md",
      bindings: {},
      match: { state: "absent", summary: m.profile_match_absent() },
    },
    literatureNotes: used ? [literature] : [],
    importedNotes: used ? [imported] : [],
    targets: [
      {
        profile: reader.resolveProfile("default")!,
        files: used
          ? [
              { file: literature, path: "literatures/My title.md" },
              { file: imported, path: "zotero_notes/Child.md" },
            ]
          : [],
      },
      {
        profile: reader.resolveProfile(papers)!,
        files: used
          ? [
              { file: literature, path: literature.path },
              { file: imported, path: imported.path },
            ]
          : [],
      },
    ],
  };
}
