import type {} from "#core/database/settings.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "#obsidian/setting-tab/context.ts";
import { cx } from "class-variance-authority";
import { Effect, Option, Stream } from "effect";
import type {
  ExtraButtonComponent,
  Setting,
  SettingDefinitionItem,
  SettingDefinitionList,
  SettingGroupItem,
} from "obsidian";
import { ButtonComponent } from "obsidian";

import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import type { ConfirmOptions } from "@zotlit/obsidian-kit/confirm.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { leaveSettingsFor } from "@zotlit/obsidian-kit/plugin-host.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { dataSize } from "@zotlit/shared/storage-usage";
import { ZOTERO_LOCALES } from "@zotlit/zotero-compat";

import type {
  LibrarySourceKind,
  LibrarySourceView,
  OtherDataScope,
  OtherDataView,
} from "./service.ts";
import { LibrarySource } from "./service.ts";
import type { OnlineLibraryStatus } from "./status.ts";
import {
  accountStepOf,
  formatSyncTime,
  isProblem,
  statusText,
} from "./status.ts";
import type { StoredReplicaFolder } from "./stored-replica.ts";
import { syncOnlineLibrary } from "./sync-action.ts";
import type { PaperToDecide, UnsentLeft } from "./unsent-library.ts";
import {
  elsewhereLine,
  UnsentLibrary,
  unsentLibraryLines,
} from "./unsent-library.ts";

import { AUTOMATIC_ZOTERO_LANGUAGE } from "#core/database/settings.ts";
import { paintEach } from "#obsidian/setting-tab/effect-tab.ts";

export const CREATE_KEY_URL = "https://www.zotero.org/settings/keys/new";

const source = Effect.map(LibrarySource, (service) => service);

export const librarySourceRebuild = Effect.map(LibrarySource, (service) =>
  service.viewChanges.pipe(
    Stream.map(
      ({ selected, actions, status }) =>
        `${selected}:${actions.replace !== null}:${status.kind === "no-key"}:${status.kind === "off"}`,
    ),
    Stream.changes,
    Stream.drop(1),
  ),
);

export function fileSourceActive(ctx: SettingTabContext): boolean {
  return Option.match(ctx.tab.sync(Effect.serviceOption(LibrarySource)), {
    onNone: () => true,
    onSome: (service) => service.active === "file",
  });
}

function sourceItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_library_source",
    name: m.settings_library_source_name(),
    desc: m.settings_library_source_desc(),
    render: (setting) => {
      const desc = createFragment();
      desc.append(m.settings_library_source_desc());
      desc.append(createEl("br"));
      desc.append(
        createEl("small", { text: m.settings_db_device_override_note() }),
      );
      setting.setDesc(desc).addDropdown((dropdown) => {
        dropdown
          .addOption("file", m.settings_library_source_file())
          .addOption("web-api", m.settings_library_source_web_api())
          .setValue(
            ctx.tab.sync(
              Effect.flatMap(source, (s) =>
                Effect.map(s.view, (view) => view.selected),
              ),
            ),
          )
          .onChange((value) => {
            void ctx.tab.run(
              Effect.flatMap(source, (s) =>
                s.select(value as LibrarySourceKind),
              ),
              m.settings_failed_library_source(),
            );
          });
      });
    },
  };
}

export const WEB_API_KEY_CONTROL = "zotlit.online-library-key";
export const ONLINE_KEY_ROW_ID = "settings_online_key";
const ADVANCED_GROUP_ID = "settings_online_advanced";

export const keySecretControl = {
  claims: (key: string) => key === WEB_API_KEY_CONTROL,
  read: (_key: string) =>
    Effect.flatMap(source, (service) =>
      Effect.map(service.keySecret, (name) => name ?? ""),
    ),
  write: (_key: string, value: unknown) =>
    Effect.flatMap(source, (service) =>
      service.selectKeySecret(typeof value === "string" ? value : null),
    ),
};

function keyItem(accountOffered: boolean): SettingGroupItem<SettingsKey> {
  const desc = createFragment();
  if (accountOffered) desc.append(m.settings_online_key_account_note(), " ");
  desc.append(m.settings_online_key_desc(), " ");
  desc.append(
    createEl("a", {
      text: m.settings_online_key_create(),
      href: CREATE_KEY_URL,
    }),
  );
  return {
    id: ONLINE_KEY_ROW_ID,
    name: m.settings_online_key_name(),
    desc,
    control: {
      type: "secret",
      key: WEB_API_KEY_CONTROL as SettingsKey,
    },
  };
}

function acceptedText(status: OnlineLibraryStatus): string {
  if (
    status.kind !== "running" ||
    status.account === null ||
    status.sync.problem?._tag === "key-invalid" ||
    status.sync.problem?._tag === "no-access"
  )
    return "";
  const username = status.account;
  return status.fromAccount
    ? m.settings_online_account_connected({ username })
    : m.settings_online_key_accepted({ username });
}

const signIn = (anchor: HTMLElement) =>
  Effect.flatMap(AccountEntry, (entry) =>
    Option.match(entry, {
      onNone: () => Effect.void,
      onSome: (offered) => offered.activate(anchor),
    }),
  );
const connectZotero = Effect.flatMap(source, (s) => s.connectZotero);
const stopSync = Effect.flatMap(source, (s) => s.stopSync);

function statusItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_online_status",
    name: m.settings_online_status_name(),
    render: (setting) => renderStatusRow(setting, ctx),
  };
}

const STEP_LABELS = {
  "sign-in": () => m.settings_account_sign_in_action(),
  connect: () => m.settings_online_connect_action(),
  stop: () => m.settings_online_stop_sync(),
  sync: () => m.settings_online_sync_now(),
};

function renderStatusRow(setting: Setting, ctx: SettingTabContext): () => void {
  const text = createSpan();
  const accepted = createSpan();
  const acceptedBreak = createEl("br");
  const desc = createFragment();
  desc.append(text, acceptedBreak, accepted);
  let next: keyof typeof STEP_LABELS = "sync";
  let button: ButtonComponent | undefined;
  let checkAgain: ExtraButtonComponent | undefined;
  setting
    .setDesc(desc)
    .addExtraButton((b) => {
      checkAgain = b
        .setIcon("refresh-cw")
        .setTooltip(m.settings_account_refresh_action())
        .onClick(() => void ctx.tab.run(syncOnlineLibrary));
    })
    .addButton((b) => {
      button = b.setCta().onClick(() => {
        if (next === "sync") void ctx.tab.run(syncOnlineLibrary);
        else if (next === "stop") void ctx.tab.run(stopSync);
        else
          void ctx.tab.run(
            next === "sign-in" ? signIn(b.buttonEl) : connectZotero,
            m.settings_failed_account(),
          );
      });
    });
  const paint = ({ status, actions }: LibrarySourceView) => {
    text.textContent = statusText(status, formatSyncTime);
    const connected = acceptedText(status);
    accepted.textContent = connected;
    acceptedBreak.classList.toggle(cx("zt:hidden"), !connected);
    accepted.classList.toggle(cx("zt:hidden"), !connected);
    text.classList.toggle("mod-warning", isProblem(status));
    next = accountStepOf(status) ?? (actions.stopSync ? "stop" : "sync");
    button
      ?.setButtonText(STEP_LABELS[next]())
      .setDisabled(next === "sync" && !actions.syncNow);
    checkAgain?.extraSettingsEl.toggle(next === "connect");
  };
  return ctx.tab.mount(
    Effect.flatMap(source, (service) => paintEach(service.viewChanges, paint)),
  );
}

const unsentLibrary = Effect.map(UnsentLibrary, (library) => library);

function paperLink({ label }: PaperToDecide, open: () => void): HTMLElement {
  const link = createEl("a", {
    text: label,
    href: "#",
  });
  link.addEventListener("click", (event) => {
    event.preventDefault();
    open();
  });
  const line = createDiv();
  line.append(link);
  return line;
}

function elsewhereRow(text: string, discard: () => void): HTMLElement {
  const row = createDiv({
    cls: cx("zt:mt-2 zt:flex zt:items-center zt:justify-between zt:gap-3"),
  });
  row.createSpan({ text });
  new ButtonComponent(row)
    .setButtonText(m.annot_view_conflict_discard())
    .onClick(discard);
  return row;
}

function unsentItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_online_unsent",
    name: m.settings_online_unsent_name(),
    render: (setting) => {
      const linesEl = createDiv({ attr: { role: "status" } });
      const elsewhereEl = createDiv();
      const desc = createFragment();
      desc.append(linesEl, elsewhereEl);
      setting.setDesc(desc);
      return ctx.tab.mount(
        Effect.flatMap(unsentLibrary, ({ changes, open, discard }) =>
          paintEach(changes, (state) => {
            elsewhereEl.replaceChildren(
              ...state.elsewhere.map((unsent) =>
                elsewhereRow(
                  elsewhereLine(state.source, unsent),
                  () =>
                    void ctx.tab.run(
                      discard(unsent.target),
                      m.settings_failed_unsent_discard(),
                    ),
                ),
              ),
            );
            linesEl.replaceChildren(
              ...unsentLibraryLines(state).map((text) => createDiv({ text })),
              ...state.toDecide.map((paper) =>
                paperLink(
                  paper,
                  () =>
                    void ctx.tab.run(
                      leaveSettingsFor(
                        open({
                          attachmentKey: paper.attachmentKey,
                          annotationKey: paper.annotationKeys[0],
                        }),
                      ),
                    ),
                ),
              ),
            );
          }),
        ),
      );
    },
  };
}

function turnOnItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_online_turn_on",
    name: m.settings_online_turn_on_name(),
    desc: m.settings_online_turn_on_desc(),
    visible: () =>
      ctx.tab.sync(
        Effect.flatMap(source, (s) =>
          Effect.map(s.view, (view) => view.status.kind === "off"),
        ),
      ),
    render: (setting) => {
      setting.addButton((b) =>
        b
          .setButtonText(m.settings_online_turn_on_action())
          .setCta()
          .onClick(
            () =>
              void ctx.tab.run(
                Effect.flatMap(source, (s) => s.turnOn),
                m.settings_failed_online_sync(),
              ),
          ),
      );
    },
  };
}

function replaceItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_online_replace",
    name: m.settings_online_replace_name(),
    desc: m.settings_online_replace_desc(),
    visible: () =>
      ctx.tab.sync(
        Effect.flatMap(source, (s) =>
          Effect.map(s.view, (view) => view.actions.replace !== null),
        ),
      ),
    render: (setting) => {
      const shown = ctx.tab.sync(
        Effect.flatMap(source, (s) =>
          Effect.map(s.view, (view) => view.actions.replace),
        ),
      );
      setting.addButton((b) =>
        b
          .setButtonText(m.settings_online_replace_action())
          .setDestructive()
          .onClick(
            () =>
              void ctx.tab.run(
                Effect.flatMap(source, (s) =>
                  shown === null ? Effect.void : s.replaceData(shown),
                ),
                m.settings_failed_online_sync(),
              ),
          ),
      );
    },
  };
}

function languageItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  const { language } = ctx.tab.sync(Effect.map(ObsidianEnv, (env) => env));
  const names = new Intl.DisplayNames([language, "en"], { type: "language" });
  const name = (locale: string) => names.of(locale) ?? locale;
  const { automatic } = ctx.tab.sync(Effect.flatMap(source, (s) => s.language));
  const options: Record<string, string> = {
    [AUTOMATIC_ZOTERO_LANGUAGE]: m.settings_online_language_automatic({
      language: name(automatic),
    }),
  };
  for (const locale of [...ZOTERO_LOCALES].sort((a, b) =>
    name(a).localeCompare(name(b), language),
  ))
    options[locale] = name(locale);
  return {
    id: "settings_online_language",
    name: m.settings_online_language_name(),
    desc: m.settings_online_language_desc(),
    control: { type: "dropdown", key: "zotero.language", options },
  };
}

function removalQuestion(left: UnsentLeft | null): ConfirmOptions {
  const question = {
    title: m.modal_online_remove_title(),
    content: m.modal_online_remove_content(),
    action: m.modal_online_remove_action(),
    cancel: m.modal_online_remove_cancel(),
    destructive: true,
  };
  if (left === null)
    return {
      ...question,
      content: `${m.modal_online_remove_unsent_unknown()} ${question.content}`,
    };
  const { count } = left;
  if (count === 0) return question;
  return {
    ...question,
    content: `${m.modal_online_remove_unsent({ count })} ${question.content}`,
    action: m.modal_online_remove_unsent_action(),
  };
}

function confirmRemoveData(ctx: SettingTabContext): void {
  void ctx.tab.run(
    Effect.gen(function* () {
      const left = yield* (yield* unsentLibrary).left;
      if (!(yield* awaitConfirm(removalQuestion(left), ctx.app))) return;
      yield* (yield* source).removeData;
      if (left) yield* left.remove;
    }),
    m.settings_failed_online_remove(),
  );
}

function removeItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_online_remove",
    name: m.settings_online_remove_name(),
    desc: m.settings_online_remove_desc(),
    action: () => confirmRemoveData(ctx),
  };
}

function reloadItem(ctx: SettingTabContext): SettingGroupItem<SettingsKey> {
  return {
    id: "settings_library_source_reload",
    name: m.settings_library_source_reload_name(),
    desc: m.settings_library_source_reload_desc(),
    visible: () =>
      ctx.tab.sync(
        Effect.flatMap(source, (s) =>
          Effect.map(s.view, (view) => view.selected !== s.active),
        ),
      ),
    render: (setting) => {
      setting.addButton((b) =>
        b
          .setButtonText(m.settings_library_source_reload_action())
          .setCta()
          .onClick(
            () => void ctx.tab.run(Effect.flatMap(source, (s) => s.reload)),
          ),
      );
    },
  };
}

const otherData = Effect.flatMap(source, (s) => s.otherData);

const otherDataKey = (data: OtherDataView): string =>
  data.kind === "listed"
    ? JSON.stringify([
        data.scope,
        data.folders.map(({ id, bytes, changed }) => [
          id,
          bytes,
          changed?.epochMilliseconds ?? null,
        ]),
      ])
    : data.kind === "unreadable"
      ? `unreadable:${data.message}`
      : "unread";

export const onlineLibraryDataRebuild = Effect.map(LibrarySource, (service) =>
  service.otherDataChanges.pipe(
    Stream.map((data) => otherDataKey(data)),
    Stream.changes,
    Stream.drop(1),
  ),
);

export interface OtherFolderWords {
  readonly desc: string;
  readonly title: string;
  readonly content: string;
}

type OtherFolderWarning = "search-index" | "gone-vault" | "shared";

export function otherFolderWarning(
  scope: OtherDataScope,
  holds: StoredReplicaFolder["holds"],
): OtherFolderWarning {
  if (holds === "search-index") return "search-index";
  return scope === "gone-vaults" ? "gone-vault" : "shared";
}

function otherFolderWords(
  scope: OtherDataScope,
  { id, holds, bytes, changed }: StoredReplicaFolder,
): OtherFolderWords {
  const size = dataSize(bytes);
  const detail = changed
    ? m.settings_online_data_folder_desc({
        size,
        changed: formatSyncTime(toInstant(changed)),
      })
    : size;
  const warning = otherFolderWarning(scope, holds);
  if (warning === "search-index")
    return {
      desc: m.settings_online_data_folder_index({ detail }),
      title: m.modal_online_data_remove_index_title({ id }),
      content: m.modal_online_data_remove_index_content(),
    };
  return {
    desc: detail,
    title: m.modal_online_data_remove_title({ id }),
    content:
      warning === "gone-vault"
        ? m.modal_online_data_remove_gone_content()
        : m.modal_online_data_remove_shared_content(),
  };
}

function othersDesc(data: OtherDataView): string | DocumentFragment {
  if (data.kind === "listed")
    return data.scope === "gone-vaults"
      ? m.settings_online_data_others_gone_desc()
      : m.settings_online_data_others_shared_desc();
  if (data.kind === "unread") return m.settings_online_data_others_reading();
  const desc = createFragment();
  desc.append(createSpan({ cls: "mod-warning", text: data.message }));
  return desc;
}

function confirmRemoveOther(
  ctx: SettingTabContext,
  scope: OtherDataScope,
  folder: StoredReplicaFolder,
): void {
  void ctx.tab.run(
    Effect.gen(function* () {
      const { title, content } = otherFolderWords(scope, folder);
      const confirmed = yield* awaitConfirm(
        {
          title,
          content,
          action: m.modal_online_remove_action(),
          cancel: m.modal_online_remove_cancel(),
          destructive: true,
        },
        ctx.app,
      );
      if (confirmed) yield* (yield* source).removeOtherData(folder.id);
    }),
    m.settings_failed_online_remove(),
  );
}

export function onlineLibraryDataItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  const data = ctx.tab.sync(otherData);
  const list: SettingDefinitionList<SettingsKey> = {
    type: "list",
    id: "settings_online_data_list",
    emptyState:
      data.kind === "listed"
        ? m.settings_online_data_others_empty()
        : data.kind === "unread"
          ? m.settings_online_data_others_reading()
          : data.message,
    ...(data.kind === "listed" && {
      onDelete: (index: number) => {
        const folder = data.folders[index];
        if (folder) confirmRemoveOther(ctx, data.scope, folder);
      },
    }),
    items:
      data.kind === "listed"
        ? data.folders.map((folder) => ({
            id: `settings_online_data_folder:${folder.id}`,
            name: folder.id,
            desc: otherFolderWords(data.scope, folder).desc,
            searchable: false,
          }))
        : [],
  };
  return [
    {
      type: "group",
      id: "settings_online_data",
      heading: m.settings_online_data_heading(),
      items: [
        {
          id: "settings_online_data_this",
          name: m.settings_online_remove_name(),
          desc: m.settings_online_remove_desc(),
          action: () => confirmRemoveData(ctx),
        },
        {
          id: "settings_online_data_others",
          name: m.settings_online_data_others_name(),
          desc: othersDesc(data),
          render: () =>
            ctx.tab.mount(Effect.flatMap(source, (s) => s.readOtherData)),
        },
      ],
    },
    list,
  ];
}

export function librarySourceItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  const shown = (item: SettingGroupItem<SettingsKey>) =>
    typeof item.visible === "function"
      ? item.visible()
      : item.visible !== false;
  const when =
    (test: (service: LibrarySource["Service"]) => Effect.Effect<boolean>) =>
    (item: SettingGroupItem<SettingsKey>) =>
      ({
        ...item,
        visible: () =>
          ctx.tab.sync(Effect.flatMap(source, (service) => test(service))) &&
          shown(item),
      }) as SettingGroupItem<SettingsKey>;
  const online = when((s) =>
    Effect.map(s.view, (view) => view.selected === "web-api"),
  );
  const running = (item: SettingGroupItem<SettingsKey>) =>
    online(when((s) => Effect.succeed(s.active === "web-api"))(item));
  const choosable = when((s) => Effect.succeed(s.kinds.length > 1));
  const accountOffered = Option.isSome(ctx.tab.sync(AccountEntry));
  const key = online(keyItem(accountOffered));
  return [
    {
      type: "group",
      id: "settings_library_source_group",
      heading: m.settings_library_source_heading(),
      items: [
        choosable(sourceItem(ctx)),
        choosable(reloadItem(ctx)),
        ...(accountOffered ? [] : [key]),
        running(statusItem(ctx)),
        unsentItem(ctx),
        running(turnOnItem(ctx)),
        running(replaceItem(ctx)),
        online(languageItem(ctx)),
        online(removeItem(ctx)),
      ],
    },
    ...(accountOffered
      ? [
          {
            type: "group" as const,
            id: ADVANCED_GROUP_ID,
            heading: m.settings_online_advanced_heading(),
            visible: () => shown(key),
            items: [key],
          },
        ]
      : []),
  ];
}

declare module "#obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    AccountEntry: AccountEntry;
    LibrarySource: LibrarySource;
    ObsidianEnv: ObsidianEnv;
    UnsentLibrary: UnsentLibrary;
  }
}
