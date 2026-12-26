import { Effect } from "effect";
import type {
  SettingControl,
  SettingDefinition,
  SettingDefinitionGroup,
  Setting,
  SettingGroupItem,
} from "obsidian";

import { awaitConfirm } from "@zotlit/obsidian-kit/confirm.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  SettingsKey,
  SettingTabContext,
} from "@zotlit/plugin-services/obsidian/setting-tab/context.ts";
import { SettingTab } from "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts";
import { loadRows } from "@zotlit/plugin-services/obsidian/setting-tab/load-row.ts";
import type { AutoTrim } from "@zotlit/templates/constants";

import { reportCitationTemplateOpen } from "./actions.ts";
import { appendCompileError } from "./compile-error.ts";
import type { CitationTemplateStatus } from "./service.ts";
import { Template } from "./service.ts";
import type { TemplateWorkbenchLauncher } from "./workbench-launcher.ts";

import { templateSettings } from "#core/template/settings.ts";

const TRIM_KEEP = "keep";

export type AutoTrimKey =
  | "template.auto-trim-leading"
  | "template.auto-trim-trailing";

export const AUTO_TRIM_KEYS: ReadonlySet<SettingsKey> = new Set<AutoTrimKey>([
  "template.auto-trim-leading",
  "template.auto-trim-trailing",
]);

export function encodeAutoTrim(value: unknown): string {
  return value === "nl" || value === "slurp" ? value : TRIM_KEEP;
}

export function decodeAutoTrim(value: unknown): AutoTrim {
  return value === "nl" || value === "slurp" ? value : false;
}

const rebuild = SettingTab.use((tab) => tab.update);

export function templateEngineGroup(
  ctx: SettingTabContext,
): SettingDefinitionGroup<SettingsKey> {
  return {
    type: "group",
    id: "settings_advanced_template_engine",
    heading: m.settings_advanced_template_engine_heading(),
    items: templateEngineItems(ctx),
  };
}

function templateEngineItems(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey>[] {
  return [
    {
      id: "settings_template_folder",
      name: m.settings_template_folder_name(),
      desc: m.settings_template_folder_desc(),
      control: {
        type: "folder",
        key: "template.folder",
        placeholder: templateSettings.defaults["template.folder"],
      },
    },
    ...compiledTemplateItems(ctx),
  ];
}

function compiledTemplateItems(
  ctx: SettingTabContext,
): SettingGroupItem<SettingsKey>[] {
  const templates = ctx.tab.outcome(Template);
  const row = {
    id: "settings_template_js_enable",
    name: m.settings_template_js_enable_name(),
  };
  if (templates.state !== "ready") return loadRows(templates, row);
  const { javascriptTemplatesEnabled, unrecognizedFiles } = templates.value;
  return [
    {
      ...row,
      desc: m.settings_template_js_enable_desc(),
      render: (setting) => {
        renderJsTemplatesButton(setting, ctx, {
          enabled: javascriptTemplatesEnabled,
        });
      },
    },
    {
      id: "settings_template_trim_leading",
      name: m.settings_template_trim_leading_name(),
      desc: m.settings_template_trim_desc(),
      visible: () => javascriptTemplatesEnabled,
      control: trimControl("template.auto-trim-leading"),
    },
    {
      id: "settings_template_trim_trailing",
      name: m.settings_template_trim_trailing_name(),
      desc: m.settings_template_trim_desc(),
      visible: () => javascriptTemplatesEnabled,
      control: trimControl("template.auto-trim-trailing"),
    },
    ...unrecognizedFiles.map((path) => ({
      id: `settings_template_unrecognized:${path}`,
      name: m.settings_template_unrecognized_name(),
      desc: m.settings_template_unrecognized_desc({ path }),
      searchable: false,
    })),
  ];
}

export function citationTextItems(
  ctx: SettingTabContext,
): SettingDefinition<SettingsKey>[] {
  const templates = ctx.tab.outcome(Template);
  const row = {
    id: "settings_citation_text",
    name: m.settings_citation_text_name(),
  };
  if (templates.state !== "ready") return loadRows(templates, row);
  return [
    {
      ...row,
      desc: m.settings_citation_text_desc(),
      render: (setting) => {
        renderCitationTextRow(setting, ctx, templates.value.citation);
      },
    },
  ];
}

export function citationTemplatePresentation(status: CitationTemplateStatus) {
  return {
    source: status.customized
      ? { kind: "document" as const, text: status.path }
      : {
          kind: "built-in" as const,
          text: m.settings_template_using_default(),
        },
    inertWarning: status.inertPath
      ? m.settings_template_inert_eta({ path: status.inertPath })
      : undefined,
    compileError: status.compileError,
    open: m.settings_citation_text_open(),
    reset: status.customized ? m.settings_template_reset() : undefined,
  };
}

function letObsidianRebuildRow(focused: HTMLElement): void {
  focused.blur();
}

function renderCitationTextRow(
  setting: Setting,
  ctx: SettingTabContext,
  status: CitationTemplateStatus,
): void {
  const row = citationTemplatePresentation(status);
  const desc = createFragment();
  desc.append(m.settings_citation_text_desc());
  desc.append(createEl("br"));
  if (row.source.kind === "document") {
    const code = createEl("code");
    code.textContent = row.source.text;
    desc.append(code);
  } else {
    desc.append(row.source.text);
  }
  if (row.inertWarning) {
    const inert = createDiv();
    inert.className = cn("zt:mt-2 zt:text-(--text-warning)");
    inert.textContent = row.inertWarning;
    desc.append(inert);
  }
  if (row.compileError) {
    appendCompileError(
      desc,
      row.compileError,
      m.settings_template_compile_error(),
    );
  }
  setting.setDesc(desc);

  setting.addButton((btn) =>
    btn
      .setIcon("pencil")
      .setTooltip(row.open)
      .onClick(() => {
        letObsidianRebuildRow(btn.buttonEl);
        void ctx.tab.run(
          reportCitationTemplateOpen().pipe(Effect.ensuring(rebuild)),
        );
      }),
  );

  const reset = row.reset;
  if (reset === undefined) return;
  setting.addButton((btn) =>
    btn
      .setIcon("rotate-ccw")
      .setTooltip(reset)
      .setDestructive()
      .onClick(() => {
        letObsidianRebuildRow(btn.buttonEl);
        void ctx.tab.run(
          resetCitationText(ctx, status.path),
          m.settings_failed_citation_text_reset(),
        );
      }),
  );
}

function resetCitationText(ctx: SettingTabContext, path: string) {
  return Effect.gen(function* () {
    const confirmed = yield* awaitConfirm(
      {
        title: m.settings_citation_text_reset_confirm_title(),
        content: m.settings_citation_text_reset_confirm_body({ path }),
        action: m.settings_template_reset(),
        destructive: true,
      },
      ctx.app,
    );
    if (!confirmed) return;
    yield* (yield* Template).restoreCitationTemplate;
    yield* (yield* Notifier).show(m.notice_citation_text_reset());
  }).pipe(Effect.ensuring(rebuild));
}

function trimControl(key: AutoTrimKey): SettingControl<SettingsKey> {
  return {
    type: "dropdown",
    key,
    defaultValue: TRIM_KEEP,
    options: {
      [TRIM_KEEP]: m.settings_template_trim_disable(),
      nl: m.settings_template_trim_nl(),
      slurp: m.settings_template_trim_slurp(),
    },
  };
}

function renderJsTemplatesButton(
  setting: Setting,
  ctx: SettingTabContext,
  { enabled }: { readonly enabled: boolean },
): void {
  setting.addButton((btn) => {
    if (enabled) {
      btn.setButtonText(m.settings_template_js_turn_off());
    } else {
      btn.setButtonText(m.settings_template_js_turn_on()).setDestructive();
    }
    btn.onClick(() => {
      void ctx.tab.run(
        applyJsTemplatesFlag(ctx, !enabled).pipe(Effect.ensuring(rebuild)),
        m.settings_failed_js_templates(),
      );
    });
  });
}

function applyJsTemplatesFlag(ctx: SettingTabContext, enabled: boolean) {
  return Effect.gen(function* () {
    const template = yield* Template;
    if (!enabled) return yield* template.setJavascriptTemplatesEnabled(false);
    const confirmed = yield* awaitConfirm(
      {
        title: m.settings_template_js_confirm_title(),
        content: m.settings_template_js_confirm_body(),
        action: m.settings_template_js_confirm_action(),
        cta: true,
      },
      ctx.app,
    );
    if (confirmed) yield* template.setJavascriptTemplatesEnabled(true);
  });
}

declare module "@zotlit/plugin-services/obsidian/setting-tab/effect-tab.ts" {
  interface SettingTabServiceRegistry {
    Template: Template;
    TemplateWorkbenchLauncher: TemplateWorkbenchLauncher;
  }
}
