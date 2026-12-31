import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Exit } from "effect";
import { expect, vi } from "vitest";

import { profileServiceFixture } from "@zotlit/notes/__fixtures__/profile/service.ts";
import { ShareProfileModal } from "@zotlit/notes/obsidian/profile/share-profile-modal.ts";
import { Modal } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { SettingTabContext } from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { defaultProfileActions, profileActions } from "./profiles-page.ts";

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
      const ctx = stubService<SettingTabContext>("SettingTabContext", {
        tab: (yield* scopedSettingTab(services)).tab,
        app: f.app,
      });
      const actions =
        selector === "default"
          ? defaultProfileActions(ctx)
          : profileActions(ctx, selector);
      actions.share.run();
      yield* Deferred.await(shown);
      expect(opened).toHaveBeenCalledOnce();
      expect(Modal.instances.at(-1)).toBeInstanceOf(ShareProfileModal);
    }),
);
