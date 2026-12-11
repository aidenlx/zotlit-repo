import type { FileSyncSourceId } from "#core/attachment-file/file-sync.ts";
import type { WebDavSetup } from "#core/attachment-file/webdav.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import type { Eviction } from "#worker/attachment-file/store.ts";
import { Effect, Option } from "effect";
import type {
  ButtonComponent,
  SettingDefinitionItem,
  SettingGroupItem,
} from "obsidian";
import { Platform } from "obsidian";

import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { FileSync, SOURCE_NAMES } from "./file-sync.ts";
import type { AttachmentSpaceShape, SpaceLimit, SpaceView } from "./space.ts";
import {
  AttachmentSpace,
  DEFAULT_SPACE_LIMIT,
  SPACE_LIMITS,
  spaceLimitOf,
} from "./space.ts";
import { WebDavAccount } from "./webdav-account.ts";

import { resolveFileSource } from "#core/attachment-file/file-sync.ts";
import { webDavAddressOf } from "#core/attachment-file/webdav.ts";
import { dataSize } from "#obsidian/library-source/settings-rows.ts";
import { paintEach } from "#obsidian/setting-tab/effect-tab.ts";

export interface SpaceWords {
  readonly text: string;
  readonly warning: boolean;
}

/**
 * What the row of the space in use says. A store that failed says so, with
 * the advice of the Open notice where Android System WebView refuses OPFS, and
 * never shows sizes that would read as an empty store.
 */
export function spaceWords(
  view: SpaceView,
  limit: SpaceLimit,
  android: boolean,
): SpaceWords {
  switch (view.kind) {
    case "reading":
      return { text: m.settings_attachment_space_reading(), warning: false };
    case "read":
      return {
        text: m.settings_attachment_space_usage({
          kept: dataSize(view.usage.kept),
          notKept: dataSize(view.usage.notKept),
          limit: dataSize(limit),
        }),
        warning: false,
      };
    case "unavailable":
      return {
        text:
          android && view.failure.errorName === "SecurityError"
            ? m.notice_open_mobile_update_webview()
            : m.settings_attachment_space_unavailable(),
        warning: true,
      };
    case "kept-unreadable":
      return {
        text: m.settings_attachment_space_kept_unreadable(),
        warning: true,
      };
  }
}

/** What a clear reports: what it freed, or why it freed nothing. */
export function clearedNotice({ freed, usage }: Eviction): string {
  if (freed > 0)
    return m.notice_attachment_space_cleared({ size: dataSize(freed) });
  return usage.notKept > 0
    ? m.notice_attachment_space_clear_open()
    : m.notice_attachment_space_clear_none();
}

function usageItem(
  ctx: SettingTabContext,
  space: AttachmentSpaceShape,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_attachment_space_usage",
    name: m.settings_attachment_space_usage_name(),
    render: (setting) => {
      const text = createSpan();
      const desc = createFragment();
      desc.append(text);
      setting.setDesc(desc);
      const paint = (view: SpaceView) => {
        const words = spaceWords(
          view,
          ctx.tab.sync(space.limit),
          Platform.isAndroidApp,
        );
        text.textContent = words.text;
        text.classList.toggle("mod-warning", words.warning);
      };
      return ctx.tab.mount(
        Effect.all([paintEach(space.changes, paint), space.refresh], {
          concurrency: "unbounded",
          discard: true,
        }),
      );
    },
  };
}

function limitItem(
  ctx: SettingTabContext,
  space: AttachmentSpaceShape,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_attachment_space_limit",
    name: m.settings_attachment_space_limit_name(),
    desc: m.settings_attachment_space_limit_desc({
      size: dataSize(DEFAULT_SPACE_LIMIT),
    }),
    render: (setting) => {
      setting.addDropdown((dropdown) => {
        for (const limit of SPACE_LIMITS)
          dropdown.addOption(String(limit), dataSize(limit));
        dropdown
          .setValue(String(ctx.tab.sync(space.limit)))
          .onChange((value) => {
            void ctx.tab.run(space.setLimit(spaceLimitOf(Number(value))));
          });
      });
    },
  };
}

/** Asks once, clears the files that are not kept, and tells what it freed. */
export const clearUnkeptFiles = Effect.fnUntraced(function* (
  space: AttachmentSpaceShape,
  confirm: Effect.Effect<boolean>,
) {
  if (!(yield* confirm)) return;
  const eviction = yield* space.clear;
  yield* (yield* Notifier).show(clearedNotice(eviction));
});

function clearItem(
  ctx: SettingTabContext,
  space: AttachmentSpaceShape,
): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_attachment_space_clear",
    name: m.settings_attachment_space_clear_name(),
    desc: m.settings_attachment_space_clear_desc(),
    render: (setting) => {
      let button: ButtonComponent | undefined;
      setting.addButton((b) => {
        button = b
          .setButtonText(m.settings_attachment_space_clear_action())
          .setDestructive()
          .onClick(
            () =>
              void ctx.tab.run(
                clearUnkeptFiles(
                  space,
                  awaitConfirm(
                    {
                      title: m.modal_attachment_space_clear_title(),
                      content: m.modal_attachment_space_clear_content(),
                      action: m.settings_attachment_space_clear_action(),
                      cancel: m.modal_cancel(),
                      destructive: true,
                    },
                    ctx.app,
                  ),
                ),
                m.settings_failed_attachment_space_clear(),
              ),
          );
      });
      return ctx.tab.mount(
        paintEach(space.changes, (view) => {
          button?.setDisabled(
            view.kind === "unavailable" || view.kind === "kept-unreadable",
          );
        }),
      );
    },
  };
}

/**
 * The storage rows of attachment files: the space in use, kept and not kept,
 * the limit of files that are not kept, and the clear of them. A build with
 * no ZotLit Cloud has none.
 */
export function attachmentSpaceItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  const space = Option.flatten(
    ctx.tab.sync(Effect.serviceOption(AttachmentSpace)),
  );
  if (Option.isNone(space)) return [];
  return [
    {
      type: "group",
      id: "settings_attachment_space",
      heading: m.settings_attachment_space_heading(),
      items: [
        usageItem(ctx, space.value),
        limitItem(ctx, space.value),
        clearItem(ctx, space.value),
      ],
    },
  ];
}

/**
 * The file sync source of My Library, for the slot of the library source. It
 * shows when this build offers two or more sources, each as an option.
 */
export function fileSyncItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  const sync = ctx.tab.sync(Effect.serviceOption(FileSync));
  if (Option.isNone(sync) || sync.value.offered.length < 2) return [];
  const { offered, choice, byDefault } = sync.value;
  const service = sync.value;
  return [
    {
      type: "group",
      id: "settings_file_sync_group",
      items: [
        {
          id: "settings_file_sync",
          name: m.settings_file_sync_name(),
          desc: m.settings_file_sync_desc(),
          render: (setting) => {
            const desc = createFragment();
            desc.append(m.settings_file_sync_desc());
            desc.append(createEl("br"));
            desc.append(
              createEl("small", { text: m.settings_db_device_override_note() }),
            );
            setting.setDesc(desc).addDropdown((dropdown) => {
              for (const { id } of offered)
                dropdown.addOption(id, SOURCE_NAMES[id]());
              const read = resolveFileSource(
                "my-library",
                {
                  stored: ctx.tab.sync(choice),
                  byDefault: ctx.tab.sync(byDefault),
                },
                offered,
              );
              if (read.kind === "source") dropdown.setValue(read.source.id);
              dropdown.onChange((value) => {
                void ctx.tab.run(
                  Effect.andThen(
                    service.choose(value as FileSyncSourceId),
                    ctx.tab.update,
                  ),
                  m.settings_failed_file_sync(),
                );
              });
            });
          },
        },
        ...webDavItems(ctx, () => {
          const read = resolveFileSource(
            "my-library",
            {
              stored: ctx.tab.sync(choice),
              byDefault: ctx.tab.sync(byDefault),
            },
            offered,
          );
          return read.kind === "source" && read.source.id === "webdav";
        }),
      ],
    },
  ];
}

/** The control keys of the WebDAV settings, which the device keys of WebDavAccount hold. */
export const WEBDAV_CONTROLS = {
  address: "zotlit.webdav-address",
  user: "zotlit.webdav-user",
  password: "zotlit.webdav-password",
} as const satisfies Record<WebDavSetup, string>;

const webDavSettingOf = (key: string) =>
  (Object.keys(WEBDAV_CONTROLS) as WebDavSetup[]).find(
    (setting) => WEBDAV_CONTROLS[setting] === key,
  );

const webDavAccount = Effect.serviceOption(WebDavAccount);

/** Reads and writes the WebDAV settings in the device keys of WebDavAccount. */
export const webDavControl = {
  claims: (key: string) => webDavSettingOf(key) !== undefined,
  read: (key: string) =>
    Effect.flatMap(webDavAccount, (account) => {
      const setting = webDavSettingOf(key);
      return Option.isNone(account) || setting === undefined
        ? Effect.succeed("")
        : account.value.entered(setting);
    }),
  write: (key: string, value: unknown) =>
    Effect.flatMap(webDavAccount, (account) => {
      const setting = webDavSettingOf(key);
      return Option.isNone(account) || setting === undefined
        ? Effect.void
        : account.value
            .enter(setting, typeof value === "string" ? value : "")
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning("A WebDAV setting was not saved").pipe(
                  Effect.annotateLogs({ error: error.operation }),
                ),
              ),
            );
    }),
};

/** What the address row says of an address: why it is none, or that it sends the password unencrypted. */
export function webDavAddressWarning(entered: string): string | null {
  const address = webDavAddressOf(entered);
  switch (address.kind) {
    case "root":
      return address.clearText ? m.settings_webdav_address_clear_text() : null;
    case "empty":
      return null;
    case "not-absolute":
      return m.settings_webdav_address_not_absolute();
    case "credentials":
      return m.settings_webdav_address_credentials();
    case "malformed":
      return m.settings_webdav_address_malformed();
  }
}

/**
 * The address, user name and password of the WebDAV source, shown while
 * My Library reads from WebDAV. The address row tells as the user types why
 * an address does not work, and that `http:` sends the password
 * unencrypted; the password is a secret of Obsidian's keychain.
 */
function webDavItems(
  ctx: SettingTabContext,
  shown: () => boolean,
): SettingGroupItem<SettingsKey>[] {
  const account = ctx.tab.sync(webDavAccount);
  if (Option.isNone(account)) return [];
  const webdav = account.value;
  return [
    {
      id: "settings_webdav_address",
      name: m.settings_webdav_address_name(),
      desc: m.settings_webdav_address_desc(),
      visible: shown,
      render: (setting) => {
        const warning = createSpan({ cls: "mod-warning" });
        const desc = createFragment();
        desc.append(m.settings_webdav_address_desc(), createEl("br"), warning);
        const paint = (value: string) => {
          warning.textContent = webDavAddressWarning(value) ?? "";
        };
        const current = ctx.tab.sync(webdav.entered("address"));
        paint(current);
        setting.setDesc(desc).addText((text) => {
          text
            .setPlaceholder("https://dav.example.com/dav")
            .setValue(current)
            .onChange((value) => {
              paint(value);
              void ctx.tab.run(
                webdav.enter("address", value),
                m.settings_failed_webdav(),
              );
            });
        });
      },
    },
    {
      id: "settings_webdav_user",
      name: m.settings_webdav_user_name(),
      desc: m.settings_webdav_user_desc(),
      visible: shown,
      control: { type: "text", key: WEBDAV_CONTROLS.user as SettingsKey },
    },
    {
      id: "settings_webdav_password",
      name: m.settings_webdav_password_name(),
      desc: m.settings_webdav_password_desc(),
      visible: shown,
      control: { type: "secret", key: WEBDAV_CONTROLS.password as SettingsKey },
    },
  ];
}
