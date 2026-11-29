// @vitest-environment happy-dom
import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Exit } from "effect";
import { expect, vi } from "vitest";

import { profileServiceFixture } from "@zotlit/notes/__fixtures__/profile/service.ts";
import { ShareProfileModal } from "@zotlit/notes/obsidian/profile/share-profile-modal.ts";
import {
  ExtraButtonComponent,
  Menu,
  Modal,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { profilesPage } from "./profiles-page.ts";

import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";

const id = "Bk3Qn7XvT2Lp" as ProfileId;
const source = `---
id: ${id}
name: Books
version: 1.2.3
contract: 2
filename: "{{ zt.title }}"
author: First author
description: Reading notes
folder: Books
importFolder: Imported
---
{% managed %}{% render "summary" %}{% endmanaged %}
--- zotlit:annotation ---\nAnnotation`;

effectIt.effect.each(["default", id] as const)(
  "opens Share from the %s settings row",
  (selector) =>
    Effect.gen(function* () {
      const f = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          profileServiceFixture({
            "templates/zotlit-profile.books.md": source,
            "templates/zotlit-partial.summary.md": "Shared summary",
          }),
        ),
      );
      const shown = Deferred.makeUnsafe<void>();
      const opener: { open: () => void } = Modal.prototype;
      const open = opener.open;
      const opened = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          vi.spyOn(Modal.prototype, "open").mockImplementation(function (
            this: Modal,
          ) {
            open.call(this);
            Deferred.doneUnsafe(shown, Exit.void);
          }),
        ),
      );
      const services = yield* Effect.promise(() => f.runtime.context());
      const page = profilesPage(
        stubService<SettingTabContext>("SettingTabContext", {
          tab: (yield* scopedSettingTab(services)).tab,
          app: f.app,
        }),
      );
      const label =
        selector === "default" ? m.settings_profile_default_name() : "Books";
      const rows = page.items!.flatMap((item) =>
        "type" in item && item.type === "list" ? (item.items ?? []) : [item],
      );
      const row = rows.find((item) => "name" in item && item.name === label);
      if (!row) throw new Error("Profile row missing");
      const setting = renderRow(row);
      const more = setting.components
        .filter((control) => control instanceof ExtraButtonComponent)
        .find((button) => button.tooltip === m.workbench_more_actions())!;
      Object.assign(more, {
        extraSettingsEl: document.createElement("button"),
      });
      more.click();
      Menu.instances
        .at(-1)!
        .items.find((item) => item.title === m.settings_profile_share())!
        .click();
      yield* Deferred.await(shown);
      expect(opened).toHaveBeenCalledOnce();
      const modal = Modal.instances.at(-1)!;
      expect(modal).toBeInstanceOf(ShareProfileModal);
      modal.onOpen();
      expect(modal.title).toBe(m.profile_share_title({ label }));
      modal.onClose();
    }),
);
