import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
// @vitest-environment happy-dom
import { assert, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Ref } from "effect";
import type { SettingDefinitionList } from "obsidian";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { makeGraphBuilt } from "@zotlit/plugin-kernel/graph-built.ts";

import { attachmentImportFixture } from "./__fixtures__.ts";
import { approvedFoldersPage } from "./approved-folders.ts";
import { AttachmentImport } from "./service.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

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
    const folders = yield* Ref.make<readonly string[]>(["/a", "/b"]);
    const revoked = yield* Deferred.make<void>();
    const { list } = yield* folderList(
      stubService<AttachmentImport["Service"]>("AttachmentImport", {
        approvedFolders: Ref.get(folders),
        revokeFolder: (folder) =>
          Ref.update(folders, (all) =>
            all.filter((path) => path !== folder),
          ).pipe(Effect.andThen(Deferred.succeed(revoked, undefined))),
      }),
    );

    expect(list.items?.map((item) => item.name)).toEqual(["/a", "/b"]);
    list.onDelete?.(0);
    yield* Deferred.await(revoked);
    const foldersValue = yield* Ref.get(folders);
    expect(foldersValue).toEqual(["/b"]);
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
