import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
// @vitest-environment happy-dom
import { assert, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect } from "effect";
import type { SettingDefinitionList } from "obsidian";

import { fixedLoad } from "@zotlit/plugin-kernel/__fixtures__/graph-built.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { makeGraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";

import { attachmentImportFixture } from "./__fixtures__/attachment-import.ts";
import { approvedFoldersPage } from "./approved-folders.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";
import { AttachmentImport } from "#obsidian/attachment-import/tag.ts";

const folderList = Effect.fnUntraced(function* (
  service: AttachmentImport["Service"],
) {
  const { tab } = yield* scopedSettingTab(
    Context.make(AttachmentImport, service),
  );
  const page = approvedFoldersPage(
    stubService<SettingTabContext>("SettingTabContext", { tab }),
  );
  const list = page.items?.find(
    (item): item is SettingDefinitionList<SettingsKey> =>
      "type" in item && item.type === "list",
  );
  assert(list, "Approved folder list missing");
  return { list };
});

it.effect("lists the approved folders and revokes the one deleted", () =>
  Effect.gen(function* () {
    const revoked = yield* Deferred.make<string>();
    const { list } = yield* folderList(
      stubService<AttachmentImport["Service"]>("AttachmentImport", {
        ...fixedLoad({ state: "ready", value: ["/a", "/b"] }),
        revokeFolder: (folder) => Deferred.succeed(revoked, folder),
      }),
    );

    expect(list.items?.map((item) => item.name)).toEqual(["/a", "/b"]);
    list.onDelete?.(0);
    const folder = yield* Deferred.await(revoked);
    expect(folder).toBe("/a");
  }),
);

it.effect("draws the page before the approved folders are read", () =>
  Effect.gen(function* () {
    const { service } = yield* attachmentImportFixture({
      defaults: platformDefaults,
      dataDir: "/zotero",
      baseAttachmentPath: null,
      graph: makeGraphBuilt().layer,
    });
    const { tab } = yield* scopedSettingTab(
      Context.make(AttachmentImport, service),
    );
    const page = approvedFoldersPage(
      stubService<SettingTabContext>("SettingTabContext", { tab }),
    );
    expect(page.items?.map((item) => item.id)).toEqual([
      "settings_attachment_approved_policy",
      "settings_attachment_approved_status",
    ]);
  }),
);
