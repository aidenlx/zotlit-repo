import { expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import { profileMoveOption } from "./delete-profile-modal.ts";

import { deletionPlan } from "#__fixtures__/profile/deletion.ts";

it("names each configured destination once for the kinds of notes that move", () => {
  const used = deletionPlan(true);
  const literature = used.literatureNotes[0]!;
  const imported = used.importedNotes[0]!;
  const [both, one] = used.targets;
  both!.files = [
    { file: literature, path: "literatures/2020/Smith/My title.md" },
    { file: literature, path: "literatures/2021/Jones/My title.md" },
    { file: imported, path: "zotero_notes/2020/Child.md" },
  ];
  one!.files = [
    { file: literature, path: "Books/2020/My title.md" },
    { file: imported, path: imported.path },
  ];
  expect(profileMoveOption(used, both)).toEqual({
    visible: true,
    caption: m.settings_profile_delete_move_files({
      folder: "literatures/, zotero_notes/",
    }),
  });
  expect(profileMoveOption(used, one)).toEqual({
    visible: true,
    caption: m.settings_profile_delete_move_files({ folder: "Books/" }),
  });
  expect(profileMoveOption(used, undefined).visible).toBe(false);
});
