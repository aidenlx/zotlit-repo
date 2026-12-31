import { Effect, Schema } from "effect";
import type {
  ButtonComponent,
  ExtraButtonComponent,
  SettingDefinitionItem,
  SettingDefinitionList,
  SettingDefinitionPage,
} from "obsidian";
import { Menu } from "obsidian";

import { openProfileDeletion } from "@zotlit/notes/desktop/profile/delete-profile-modal.ts";
import type { ProfileDeletionConsent } from "@zotlit/notes/desktop/profile/delete-profile-modal.ts";
import {
  importProfileDialog,
  shareProfile,
} from "@zotlit/notes/desktop/profile/dialogs.ts";
import { installedStyles } from "@zotlit/notes/desktop/profile/installed-styles.ts";
import type { NoteFeature } from "@zotlit/notes/obsidian/note-feature/service.ts";
import { addProfileDestination } from "@zotlit/notes/obsidian/profile/dialogs.ts";
import type { SettingsControlKey } from "@zotlit/notes/obsidian/profile/main-page-rows.ts";
import { Profile } from "@zotlit/notes/obsidian/profile/service.ts";
import { Template } from "@zotlit/notes/obsidian/template/service.ts";
import type { TemplateWorkbenchLauncher } from "@zotlit/notes/obsidian/template/workbench-launcher.ts";
import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { awaitModal } from "@zotlit/obsidian-kit/effect-modal.ts";
import { showMenuAtButton } from "@zotlit/obsidian-kit/menu.ts";
import { FileManager } from "@zotlit/obsidian-kit/obsidian-file-manager.ts";
import { Vault } from "@zotlit/obsidian-kit/obsidian-vault.ts";
import { leaveSettingsFor } from "@zotlit/obsidian-kit/plugin-host.ts";
import { DEFAULT_PROFILE } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import type { LibraryScope } from "@zotlit/plugin-services/obsidian/library-scope/service.ts";
import type { NoteIndex } from "@zotlit/plugin-services/obsidian/note-index/service.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { SettingTab } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import type { SettingTabEnv } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import {
  loadRows,
  loadText,
} from "@zotlit/plugin-services/obsidian/setting-tab/load-row.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { duplicateProfileToWorkbench } from "./duplicate-profile.ts";

import { explainWorkbenchOpen } from "#desktop/editor/actions.ts";
import { Customize } from "#desktop/view/customize.ts";
import { openTemplateWorkbench } from "#desktop/view/open.ts";
import { createSharedPartial } from "#desktop/view/partial-command.ts";

export class ExcludedDocumentChanged extends Schema.TaggedError<
  ExcludedDocumentChanged,
  { readonly brand: unique symbol }
>()("ExcludedDocumentChanged", { path: Schema.String }) {
  override get message(): string {
    return m.profile_import_changed();
  }
}

function profileActionsLocked(ctx: SettingTabContext): boolean {
  const settings = ctx.tab.sync(PluginSettings.use((store) => store.current));
  return (
    ctx.tab.outcome(Profile).state !== "ready" ||
    settings["note.template-conversion-pending"] === true
  );
}

function defaultDocumentEjected(ctx: SettingTabContext): boolean {
  const found = ctx.tab.outcome(Profile);
  if (found.state !== "ready") return false;
  const path = found.value.defaultDocumentPath;
  return ctx.tab.sync(Vault.use((vault) => vault.getFileByPath(path))) !== null;
}

function runAction<A, E>(
  ctx: SettingTabContext,
  action: Effect.Effect<A, E, SettingTabEnv>,
): void {
  void ctx.tab.run(
    action.pipe(Effect.andThen(SettingTab.use((tab) => tab.update))),
    m.settings_failed_profile(),
  );
}

function customize(profileId: ProfileId | typeof DEFAULT_PROFILE) {
  return Customize.use((flow) => flow.open({ profileId }));
}

export interface RowAction {
  readonly title: string;
  readonly icon: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly run: () => void;
}

function showAction<B extends ButtonComponent | ExtraButtonComponent>(
  button: B,
  { icon, title, disabled = false, run }: RowAction,
): B {
  button.setIcon(icon).setTooltip(title).setDisabled(disabled).onClick(run);
  return button;
}

function showMore(
  button: ExtraButtonComponent,
  groups: readonly (readonly RowAction[])[],
): ExtraButtonComponent {
  return button
    .setIcon("more-horizontal")
    .setTooltip(m.workbench_more_actions())
    .onClick(() => {
      const menu = new Menu();
      for (const [at, actions] of groups.entries()) {
        if (at > 0) menu.addSeparator();
        for (const { title, icon, destructive, disabled, run } of actions)
          menu.addItem((item) =>
            item
              .setTitle(title)
              .setIcon(icon)
              .setWarning(destructive ?? false)
              .setDisabled(disabled ?? false)
              .onClick(run),
          );
      }
      showMenuAtButton(menu, button.extraSettingsEl);
    });
}

function customizeAction(
  ctx: SettingTabContext,
  id: ProfileId | typeof DEFAULT_PROFILE,
): RowAction {
  return {
    title: m.settings_profile_edit(),
    icon: "pencil",
    disabled: profileActionsLocked(ctx),
    run: () => runAction(ctx, customize(id)),
  };
}

export function profileActions(ctx: SettingTabContext, id: ProfileId) {
  const disabled = profileActionsLocked(ctx);
  return {
    customize: customizeAction(ctx, id),
    duplicate: {
      title: m.settings_profile_duplicate(),
      icon: "copy",
      disabled,
      run: () => runAction(ctx, duplicateProfileToWorkbench(id)),
    },
    share: {
      title: m.settings_profile_share(),
      icon: "share",
      disabled,
      run: () => runAction(ctx, shareProfile(ctx.app, id)),
    },
    delete: {
      title: m.settings_profile_delete(),
      icon: "trash-2",
      destructive: true,
      disabled,
      run: () => runAction(ctx, deleteProfile(ctx, id)),
    },
  } satisfies Record<string, RowAction>;
}

export function defaultProfileActions(ctx: SettingTabContext) {
  const disabled = profileActionsLocked(ctx);
  return {
    customize: customizeAction(ctx, DEFAULT_PROFILE),
    share: {
      title: m.settings_profile_share(),
      icon: "share",
      disabled,
      run: () => runAction(ctx, shareProfile(ctx.app, "default")),
    },
    ...(defaultDocumentEjected(ctx)
      ? {
          restore: {
            title: m.settings_profile_document_restore(),
            icon: "rotate-ccw",
            destructive: true,
            disabled,
            run: () => runAction(ctx, restoreDefaultProfile(ctx)),
          },
        }
      : {}),
  } satisfies Record<string, RowAction>;
}

export function profilesPage(
  ctx: SettingTabContext,
): SettingDefinitionPage<SettingsControlKey> {
  return {
    type: "page",
    id: "settings_page_profiles",
    name: m.settings_page_profiles(),
    desc: m.settings_page_profiles_desc(),
    items: [
      defaultProfileItem(ctx),
      profilesList(ctx),
      ...partialItems(ctx),
      ...excludedDocumentItems(ctx),
    ],
  };
}

function profilesList(
  ctx: SettingTabContext,
): SettingDefinitionList<SettingsControlKey> {
  const found = ctx.tab.outcome(Profile);
  const profiles = found.state === "ready" ? found.value.profiles : [];
  const locked = profileActionsLocked(ctx);
  return {
    type: "list",
    id: "settings_profile_other",
    heading: m.settings_profile_other_heading(),
    emptyState: loadText(found) ?? m.settings_profile_empty_desc(),
    addItem: locked
      ? undefined
      : {
          name: m.settings_profile_add(),
          action: () => runAction(ctx, addProfileDestination(ctx.app)),
        },
    extraButtons: locked
      ? undefined
      : [
          (button) =>
            button
              .setIcon("import")
              .setTooltip(m.command_import_profile_name())
              .onClick(() => runAction(ctx, importProfileDialog(ctx.app))),
        ],
    items: profiles.map((profile) => ({
      id: `settings_profile_entry:${profile.id}`,
      name: profile.label,
      desc: m.settings_profile_match_status({ state: profile.match.state }),
      searchable: false,
      render: (setting) => {
        const actions = profileActions(ctx, profile.id);
        setting.addButton((button) => showAction(button, actions.customize));
        setting.addExtraButton((button) =>
          showMore(button, [
            [actions.duplicate, actions.share],
            [actions.delete],
          ]),
        );
      },
    })),
  };
}

/** One entry for each excluded document. A repeated ID is the reason to show first. */
export function excludedDocuments<
  D extends { readonly path: string; readonly code: string },
>(diagnostics: readonly D[]): D[] {
  return [...Map.groupBy(diagnostics, ({ path }) => path).values()].map(
    (group) =>
      group.find(({ code }) => code === "duplicate-profile-id") ?? group[0]!,
  );
}

export function openDocumentAction(
  ctx: SettingTabContext,
  path: string,
): RowAction {
  return {
    title: m.settings_template_open(),
    icon: "pencil",
    run: () => runAction(ctx, openDocument(ctx, path)),
  };
}

function excludedDocumentItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsControlKey>[] {
  const found = ctx.tab.outcome(Profile);
  if (found.state !== "ready") return [];
  const diagnostics = excludedDocuments(found.value.diagnostics);
  if (diagnostics.length === 0) return [];
  return [
    ...(diagnostics.some(({ code }) => code === "duplicate-profile-id")
      ? [
          {
            id: "settings_profile_duplicate_id",
            name: m.settings_profile_duplicate_id_name(),
            desc: warning(m.settings_profile_duplicate_banner()),
          },
        ]
      : []),
    {
      type: "list",
      id: "settings_profile_excluded",
      heading: m.settings_profile_excluded_heading(),
      onDelete: (index) => {
        const diagnostic = diagnostics[index];
        if (diagnostic)
          runAction(ctx, deleteExcludedProfileDocument(ctx, diagnostic.path));
      },
      items: diagnostics.map((diagnostic) => ({
        id: `settings_profile_excluded_entry:${diagnostic.path}`,
        name: diagnostic.path,
        desc:
          diagnostic.code === "duplicate-profile-id"
            ? undefined
            : m.settings_profile_document_invalid({
                error:
                  diagnostic.reason === "invalid-profile-id"
                    ? m.settings_profile_id_invalid()
                    : diagnostic.message,
              }),
        searchable: false,
        render: (setting) => {
          setting.addExtraButton((button) =>
            showAction(button, openDocumentAction(ctx, diagnostic.path)),
          );
        },
      })),
    },
  ];
}

function warning(text: string): DocumentFragment {
  const desc = createFragment();
  desc.append(createSpan({ cls: "mod-warning", text }));
  return desc;
}

/** The reader's confirmation to delete one excluded Profile document. */
class ConfirmedDeletion {
  readonly #path: string;
  constructor(path: string) {
    this.#path = path;
  }
  get path(): string {
    return this.#path;
  }
}

function confirmDeletion(ctx: SettingTabContext, path: string) {
  return awaitConfirm(
    {
      title: m.settings_profile_excluded_delete(),
      content: m.settings_profile_delete_confirm_body(),
      action: m.settings_profile_delete(),
      destructive: true,
    },
    ctx.app,
  ).pipe(
    Effect.map((accepted) =>
      accepted ? new ConfirmedDeletion(path) : undefined,
    ),
  );
}

/** Trashes the document only while the diagnostics read after the confirmation still refuse it. */
function trashStillRefused({ path }: ConfirmedDeletion) {
  return Effect.gen(function* () {
    const diagnostics = yield* (yield* Profile).diagnostics;
    if (!diagnostics.some((diagnostic) => diagnostic.path === path))
      return yield* ExcludedDocumentChanged.make({ path });
    const file = yield* (yield* Vault).getFileByPath(path);
    if (file) yield* (yield* FileManager).trashFile(file);
  });
}

function deleteExcludedProfileDocument(ctx: SettingTabContext, path: string) {
  return Effect.gen(function* () {
    const confirmed = yield* confirmDeletion(ctx, path);
    if (confirmed) yield* trashStillRefused(confirmed);
  });
}

function openDocument(ctx: SettingTabContext, path: string) {
  return Effect.gen(function* () {
    const file = yield* (yield* Vault).getFileByPath(path);
    if (!file) return;
    const leaveSettings = yield* leaveSettingsFor(openTemplateWorkbench(file));
    yield* explainWorkbenchOpen(leaveSettings);
  });
}

function deleteProfile(ctx: SettingTabContext, id: ProfileId) {
  return Effect.gen(function* () {
    const profile = yield* Profile;
    const plan = yield* profile.prepareDelete(id);
    const styles =
      plan.literatureNotes.length + plan.importedNotes.length > 0
        ? yield* installedStyles
        : [];
    const consent = yield* awaitModal<ProfileDeletionConsent | undefined>(
      (resolve) => openProfileDeletion(ctx.app, { plan, styles }, resolve),
    );
    if (consent)
      yield* profile.delete(id, consent.target, { move: consent.move });
  });
}

function restoreDefaultProfile(ctx: SettingTabContext) {
  return Effect.gen(function* () {
    const profile = yield* Profile;
    const path = yield* profile.defaultDocumentPath;
    const confirmed = yield* awaitConfirm(
      {
        title: m.settings_profile_document_restore_title(),
        content: m.settings_profile_document_restore_desc({ path }),
        action: m.settings_profile_document_restore_action(),
        destructive: true,
      },
      ctx.app,
    );
    if (confirmed) yield* profile.restoreDefault;
  });
}

export function defaultDocumentItem(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsControlKey> {
  return {
    id: "settings_profile_document",
    name: m.settings_profile_document_name(),
    desc:
      loadText(ctx.tab.outcome(Profile)) ?? m.settings_profile_document_desc(),
    render: (setting) => {
      const { customize, restore } = defaultProfileActions(ctx);
      if (restore)
        setting.addButton((button) =>
          showAction(button, restore).setDestructive(),
        );
      setting.addButton((button) => showAction(button, customize));
    },
  };
}

function defaultProfileItem(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsControlKey> {
  return {
    id: "settings_profile_default",
    name: m.settings_profile_default_name(),
    desc: m.settings_profile_default_desc(),
    render: (setting) => {
      const { customize, share, restore } = defaultProfileActions(ctx);
      setting.addButton((button) => showAction(button, customize));
      setting.addExtraButton((button) =>
        showMore(button, [
          [share],
          ...(restore ? [[restore]] : []),
        ]).setDisabled(profileActionsLocked(ctx)),
      );
    },
  };
}

const rebuild = SettingTab.use((tab) => tab.update);

export function partialItems(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey>[] {
  const templates = ctx.tab.outcome(Template);
  if (templates.state !== "ready")
    return loadRows(templates, {
      id: "settings_partials_status",
      name: m.settings_partials_heading(),
    });
  const { partials, reservedPartials } = templates.value;
  return [
    {
      type: "list",
      id: "settings_partials",
      heading: m.settings_partials_heading(),
      emptyState: m.settings_partials_empty_desc(),
      addItem: {
        name: m.settings_partial_add(),
        action: () =>
          void ctx.tab.run(addPartial(ctx), m.settings_failed_partial_create()),
      },
      items: partials.map((partial) => ({
        id: `settings_partial_entry:${partial.path}`,
        name: partial.name,
        desc: partial.path,
        searchable: false,
        render: (setting) => {
          setting.addButton((button) =>
            button
              .setIcon("pencil")
              .setTooltip(m.settings_partial_open())
              .onClick(() => {
                button.buttonEl.blur();
                void ctx.tab.run(
                  openPartial(ctx, partial.path),
                  m.settings_failed_partial_open(),
                );
              }),
          );
          setting.addExtraButton((button) =>
            showMore(button, [[deletePartialAction(ctx, partial)]]),
          );
        },
      })),
    },
    ...reservedPartials.map(({ name, path }) => ({
      id: `settings_partial_reserved:${path}`,
      name: m.settings_partial_reserved_name(),
      desc: m.settings_partial_reserved_desc({ name, path }),
      searchable: false,
    })),
  ];
}

function addPartial(ctx: SettingTabContext) {
  return Effect.gen(function* () {
    const created = yield* createSharedPartial(ctx.app);
    if (created) yield* openPartial(ctx, created.file.path);
  }).pipe(Effect.ensuring(rebuild));
}

function openPartial(ctx: SettingTabContext, path: string) {
  return Effect.gen(function* () {
    const file = yield* (yield* Vault).getFileByPath(path);
    if (!file) return;
    yield* leaveSettingsFor(openTemplateWorkbench(file));
  });
}

interface PartialDocument {
  readonly name: string;
  readonly path: string;
}

export function deletePartialAction(
  ctx: SettingTabContext,
  partial: PartialDocument,
): RowAction {
  return {
    title: m.settings_partial_delete(),
    icon: "trash-2",
    destructive: true,
    run: () =>
      void ctx.tab.run(
        deletePartial(ctx, partial),
        m.settings_failed_partial_delete(),
      ),
  };
}

function deletePartial(ctx: SettingTabContext, partial: PartialDocument) {
  return Effect.gen(function* () {
    const confirmed = yield* awaitConfirm(
      {
        title: m.settings_partial_delete_confirm_title(),
        content: m.settings_partial_delete_confirm_body({ path: partial.path }),
        action: m.settings_partial_delete(),
        destructive: true,
      },
      ctx.app,
    );
    if (!confirmed) return;
    yield* (yield* Template).deletePartial(partial.name);
  }).pipe(Effect.ensuring(rebuild));
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    Customize: Customize;
    LibraryScope: LibraryScope;
    NoteFeature: NoteFeature;
    NoteIndex: NoteIndex;
    Profile: Profile;
    Template: Template;
    TemplateWorkbenchLauncher: TemplateWorkbenchLauncher;
    ZoteroPref: ZoteroPref;
    ZoteroReads: ZoteroReads;
  }
}
