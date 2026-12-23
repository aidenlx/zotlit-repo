import { Effect, Stream } from "effect";
import type { ButtonComponent, Setting, SettingGroupItem } from "obsidian";

import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {} from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";

import { CapabilityNotices } from "./notices.ts";
import type { OnlineEditing } from "./online-editing.ts";
import { onlineEditingLines, onlineEditingOf } from "./online-editing.ts";

export function onlineEditingRow(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_zotero_editing",
    name: m.settings_zotero_editing_name(),
    desc: m.settings_zotero_editing_desc(),
    render: (setting) => renderOnlineEditing(setting, ctx),
  };
}

function renderOnlineEditing(
  setting: Setting,
  ctx: SettingTabContext,
): () => void {
  const linesEl = createDiv({ attr: { role: "status" } });
  const desc = createFragment();
  desc.append(linesEl);
  let entry: ButtonComponent | undefined;
  setting.setDesc(desc).addButton((button) => {
    entry = button.onClick(
      () =>
        void ctx.tab.run(
          Effect.flatMap(
            CapabilityNotices,
            (notices) => notices.askOnlineAccess,
          ),
          m.settings_failed_zotero_editing_enable(),
        ),
    );
  });
  const paint = (editing: OnlineEditing) => {
    linesEl.replaceChildren(
      ...onlineEditingLines(editing).map((text) =>
        createDiv({ cls: cn("zt:block"), text }),
      ),
    );
    if (!entry) return;
    const changes =
      editing.kind === "known" && editing.entry === "change-access";
    entry.buttonEl.toggle(editing.kind !== "not-connected");
    entry.setButtonText(
      changes
        ? m.settings_online_editing_change()
        : m.capability_enable_editing(),
    );
    entry.buttonEl.classList.toggle("mod-cta", !changes);
  };
  return ctx.tab.mount(
    Effect.gen(function* () {
      const { accessChanges, checkAccess, viewChanges } = yield* LibrarySource;
      const checking = Stream.concat(
        Stream.make(true),
        Stream.as(Stream.fromEffect(checkAccess), false),
      );
      yield* Stream.zipLatestAll(viewChanges, accessChanges, checking).pipe(
        Stream.runForEach(([{ status }, current, now]) =>
          Effect.sync(() =>
            paint(onlineEditingOf({ status, access: current, checking: now })),
          ),
        ),
      );
    }),
  );
}
