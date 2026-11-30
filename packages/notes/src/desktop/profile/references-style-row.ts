import { Effect, Queue, Stream } from "effect";
import type {
  DropdownComponent,
  ExtraButtonComponent,
  Setting,
  SettingDefinitionItem,
} from "obsidian";

import {
  referencesStyleOptions,
  STYLE_DEFAULT,
} from "@zotlit/citations/core/pandoc/citation-style.ts";
import type { InstalledCslStyle } from "@zotlit/citations/core/pandoc/csl-style.ts";
import { listInstalledStyles } from "@zotlit/citations/desktop/pandoc/installed-styles.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import {
  resolvedChanged,
  ZoteroPref,
} from "@zotlit/plugin-services/core/zotero-pref/service.ts";
import { zoteroDataDir } from "@zotlit/plugin-services/desktop/database/settings-rows.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { paintEach } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { updateDefaultLiteratureNoteProfileBindings } from "#obsidian/profile/settings.ts";

const currentSettings = PluginSettings.use((settings) => settings.current);

export function referencesStyleDefinition(
  ctx: SettingTabContext,
): SettingDefinitionItem<SettingsKey> {
  return {
    id: "settings_citation_references_style",
    name: m.settings_citation_references_style_name(),
    desc: referencesStyleDescription(false),
    render: (setting) => renderReferencesStyleRow(setting, ctx),
  };
}

function renderReferencesStyleRow(
  setting: Setting,
  ctx: SettingTabContext,
): () => void {
  let dropdown: DropdownComponent | undefined;
  let refresh: ExtraButtonComponent | undefined;
  setting.addExtraButton((button) => {
    refresh = button
      .setIcon("refresh-cw")
      .setTooltip(m.settings_citation_references_style_refresh());
  });
  setting.addDropdown((control) => {
    dropdown = control;
  });
  const row = referencesStyleRow(ctx.tab, (presentation) => {
    setting.setDesc(presentation.description);
    if (!dropdown) return;
    dropdown.selectEl.replaceChildren();
    for (const { value, label } of presentation.options)
      dropdown.addOption(value, label);
    dropdown.setValue(presentation.selected);
  });
  dropdown?.onChange(row.select);
  refresh?.onClick(row.refresh);
  return row.close;
}

export function referencesStyleRow(
  tab: SettingTabContext["tab"],
  present: (state: {
    selected: string;
    options: ReturnType<typeof referencesStyleOptions>;
    description: string;
  }) => void,
) {
  let styles: readonly InstalledCslStyle[] = [];
  let stylesLoaded = false;
  const valueOf = (settings: Readonly<Settings>) =>
    settings["note.default-profile"].bindings["citation.references-style"] ??
    STYLE_DEFAULT;
  let selected = valueOf(tab.sync(currentSettings));
  const publish = (value: string) => {
    selected = value;
    present({
      selected,
      options: referencesStyleOptions(styles, selected),
      description: referencesStyleDescription(
        stylesLoaded &&
          selected !== STYLE_DEFAULT &&
          !styles.some((style) => style.id === selected),
      ),
    });
  };
  publish(selected);
  const reloads = tab.sync(Queue.unbounded<void>());
  const close = tab.mount(
    Effect.gen(function* () {
      const settings = yield* PluginSettings;
      const pref = yield* ZoteroPref;

      yield* Effect.forkScoped(
        paintEach(settings.changes, (current) => {
          const value = valueOf(current);
          if (selected !== value) publish(value);
        }),
      );
      yield* Stream.merge(
        Stream.make(undefined),
        Stream.merge(resolvedChanged(pref), Stream.fromQueue(reloads)),
      ).pipe(
        Stream.switchMap(() =>
          Stream.fromEffect(
            installedStyles.pipe(
              recover(
                (cause) =>
                  Effect.logWarning(
                    "Cannot read the installed CSL styles",
                    cause,
                  ),
                Effect.sync(() => styles),
              ),
            ),
          ),
        ),
        Stream.runForEach((installed) =>
          Effect.map(settings.current, (current) => {
            styles = installed;
            stylesLoaded = true;
            publish(valueOf(current));
          }),
        ),
      );
    }),
  );
  return {
    close,
    refresh: () => {
      Queue.offerUnsafe(reloads, undefined);
    },
    select: (value: string) => {
      selected = value;
      void tab.run(
        PluginSettings.use((settings) =>
          updateDefaultLiteratureNoteProfileBindings(settings, {
            "citation.references-style": value === STYLE_DEFAULT ? null : value,
          }),
        ),
        m.settings_failed_save(),
      );
    },
  };
}

const installedStyles = Effect.flatMap(zoteroDataDir, (dataDir) =>
  listInstalledStyles(dataDir),
);

export function referencesStyleDescription(missing: boolean): string {
  return missing
    ? m.settings_citation_references_style_warning()
    : m.settings_citation_references_style_desc();
}
