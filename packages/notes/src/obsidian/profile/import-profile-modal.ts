import type { ResolvedProfile } from "#obsidian/profile/bindings.ts";
import type {
  LiteratureNoteProfile,
  PreparedProfileImport,
} from "#obsidian/profile/service.ts";
import type { App, ButtonComponent } from "obsidian";
import {
  DropdownComponent,
  Modal,
  SuggestModal,
  TextComponent,
  ToggleComponent,
  prepareSimpleSearch,
} from "obsidian";

import { citationStyleLabel } from "@zotlit/citations/core/pandoc/citation-style.ts";
import type { InstalledCslStyle } from "@zotlit/citations/core/pandoc/csl-style.ts";
import {
  NOTE_CLASS,
  dialogFooter,
  field,
  footerButton,
  frameDialog,
  note,
  twoColumns,
} from "@zotlit/obsidian-kit/dialog-frame.ts";
import { BaseNotice } from "@zotlit/obsidian-kit/notice.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { ProfileImportPorts } from "./import-session.ts";
import { ProfileImportSession } from "./import-session.ts";

import { describeMatch } from "#obsidian/profile-selection/index.ts";
import { previewPanel } from "#obsidian/profile/preview-panel.ts";

export type ImportSource = "clipboard" | "file";

export interface ImportProfileDeps extends ProfileImportPorts {
  app: App;
  base: ResolvedProfile;
}

export class ImportSourceModal extends SuggestModal<ImportSource> {
  readonly #read: (source: ImportSource) => Promise<string | null>;
  readonly #decision = Promise.withResolvers<string | null>();
  readonly result = this.#decision.promise;
  constructor(
    app: App,
    read: (source: ImportSource) => Promise<string | null>,
  ) {
    super(app);
    this.#read = read;
    this.setPlaceholder(m.command_import_profile_name());
    this.setInstructions([
      { command: "↑↓", purpose: m.instruction_navigate() },
      { command: "↵", purpose: m.instruction_select() },
      { command: "esc", purpose: m.instruction_dismiss() },
    ]);
  }
  getSuggestions(query: string): ImportSource[] {
    const sources: ImportSource[] = ["clipboard", "file"];
    const search = prepareSimpleSearch(query);
    return sources.filter((source) => search(this.#label(source)) !== null);
  }
  renderSuggestion(source: ImportSource, el: HTMLElement): void {
    el.setText(this.#label(source));
  }
  onChooseSuggestion(source: ImportSource): void {
    this.#decision.resolve(this.#read(source));
  }
  override onClose(): void {
    queueMicrotask(() => this.#decision.resolve(null));
  }
  #label(source: ImportSource): string {
    return source === "clipboard"
      ? m.profile_import_clipboard()
      : m.profile_import_file();
  }
}

export class ImportProfileModal extends Modal {
  readonly #base: ResolvedProfile;
  readonly #plan: PreparedProfileImport;
  readonly #styles: readonly InstalledCslStyle[] | undefined;
  readonly #session: ProfileImportSession;
  readonly #decision = Promise.withResolvers<
    LiteratureNoteProfile | undefined
  >();
  readonly result = this.#decision.promise;
  #refresh = () => {};

  constructor(
    deps: ImportProfileDeps,
    options: {
      source: string;
      plan: PreparedProfileImport;
      styles: readonly InstalledCslStyle[] | undefined;
    },
  ) {
    super(deps.app);
    this.#base = deps.base;
    this.#plan = options.plan;
    this.#styles = options.styles;
    this.#session = new ProfileImportSession(deps, {
      ...options,
      onChange: () => this.#refresh(),
    });
  }

  override onOpen(): void {
    this.setTitle(m.command_import_profile_name());
    const { state } = this.#session;
    if (state.kind === "replace") this.#replace(state.plan);
    else this.#fresh(this.#plan);
  }

  #replace(plan: Extract<PreparedProfileImport, { kind: "replace" }>): void {
    frameDialog(this, { wide: false });
    this.contentEl.empty();
    this.contentEl.addClass(cn("zt:flex"), cn("zt:flex-col"), cn("zt:gap-4"));
    this.setTitle(m.profile_import_replace_title({ label: plan.held.label }));
    this.contentEl.createEl("p", {
      cls: cn("zt:text-pretty"),
      text: m.profile_import_replace_effects({
        version: plan.held.version,
        literature: plan.held.literatureNotes,
        imported: plan.held.importedNotes,
      }),
    });
    if (plan.held.keptFolders.length > 0)
      this.contentEl.createEl("p", {
        cls: NOTE_CLASS,
        text: m.profile_import_replace_folders({
          names: plan.held.keptFolders.map((name) => name || "/").join(", "),
        }),
      });
    this.#match(this.contentEl);
    this.#partials(this.contentEl);
    const status = note(this.contentEl, { status: true });
    const footer = dialogFooter(this);
    const button = footerButton(footer, m.profile_import_replace(), () =>
      this.#save(),
    ).setDestructive();
    footerButton(footer, m.profile_import_cancel(), () => this.close());
    this.#refresh = () => this.#showStatus(button, status);
  }
  #fresh(initial: PreparedProfileImport): void {
    frameDialog(this, { wide: true });
    this.contentEl.empty();
    const { controls, preview } = twoColumns(this.contentEl);
    const header = controls.createDiv({
      cls: cn("zt:flex zt:flex-col zt:gap-1"),
    });
    header.createDiv({
      text: initial.manifest.name,
      cls: cn("zt:text-base zt:leading-(--line-height-tight) zt:font-semibold"),
      attr: { role: "heading", "aria-level": "3" },
    });
    header.createDiv({
      cls: NOTE_CLASS,
      // oxlint-disable-next-line obsidianmd/no-manifest-version -- the version of the Profile
      text: [initial.manifest.version, initial.manifest.author]
        .filter(Boolean)
        .join(" · "),
    });
    if (initial.manifest.description)
      header.createEl("p", {
        cls: cn("zt:text-sm zt:leading-(--line-height-tight) zt:text-pretty"),
        text: initial.manifest.description,
      });
    const base = this.#base;
    const { missingStyle } = this.#session;
    this.#match(controls);
    new TextComponent(field(controls, m.settings_profile_folder_name()))
      .setValue(initial.manifest.folder ?? "")
      .setPlaceholder(
        m.settings_profile_same_as_default({
          value: base.bindings["note.literature-folder"] || "/",
        }),
      )
      .onChange((folder) => void this.#session.setFolder(folder));
    const styleField = field(
      controls,
      m.settings_profile_citation_style_name(),
    );
    const style = new DropdownComponent(styleField);
    const baseStyle = citationStyleLabel(
      base.bindings["citation.references-style"],
      this.#styles,
    );
    style.addOption(
      "inherit",
      m.settings_profile_same_as_default({ value: baseStyle }),
    );
    style.addOption("none", citationStyleLabel());
    for (const item of this.#styles ?? []) style.addOption(item.id, item.title);
    const sentStyle = initial.manifest.citationStyle;
    if (!this.#styles && sentStyle) style.addOption(sentStyle, sentStyle);
    style
      .setValue(
        missingStyle || initial.manifest.citationStyle === null
          ? "none"
          : (initial.manifest.citationStyle ?? "inherit"),
      )
      .onChange((value) => {
        if (value === "inherit") void this.#session.inheritCitationStyle();
        else
          void this.#session.setCitationStyle(value === "none" ? null : value);
      });
    if (missingStyle)
      note(controls, {
        text: m.profile_import_missing_style({ style: missingStyle }),
      }).set(m.profile_import_missing_style({ style: missingStyle }), "error");
    const facts = controls.createDiv({
      cls: cn("zt:flex zt:flex-col zt:gap-1"),
    });
    facts.createEl("p", {
      cls: NOTE_CLASS,
      text: m.profile_import_contents({ path: initial.path }),
    });
    facts.createEl("p", {
      cls: NOTE_CLASS,
      text: m.profile_import_none_changed(),
    });
    this.#partials(controls);
    const status = note(controls, { status: true });
    const panel = previewPanel(preview, {
      path: m.settings_profile_preview_path(),
      properties: m.settings_profile_preview_properties(),
      body: m.settings_profile_preview_body(),
    });
    const footer = dialogFooter(this);
    const button = footerButton(footer, m.profile_import_confirm(), () =>
      this.#save(),
    ).setCta();
    footerButton(footer, m.profile_import_cancel(), () => this.close());
    this.#refresh = () => {
      const { state } = this.#session;
      if (state.kind === "replace") {
        this.#replace(state.plan);
        return;
      }
      panel.set(state.kind === "ready" ? state.preview : undefined);
      this.#showStatus(button, status);
    };
    void this.#session.check();
  }

  #showStatus(button: ButtonComponent, target: ReturnType<typeof note>): void {
    const { status } = this.#session;
    button.setDisabled(!this.#session.canImport);
    target.set(status?.message ?? "", status?.tone);
  }

  #match(container: HTMLElement): void {
    const match = this.#plan.manifest.match;
    const group = container.createDiv({
      cls: cn("zt:flex zt:flex-col zt:gap-2"),
    });
    group.createEl("p", {
      cls: NOTE_CLASS,
      text:
        match === undefined ? m.profile_match_absent() : describeMatch(match),
    });
    if (match === undefined) return;
    const row = group.createDiv({
      cls: cn("zt:flex zt:items-center zt:justify-between zt:gap-3"),
    });
    row.createSpan({
      text: m.profile_import_include_match(),
      cls: cn("zt:text-sm zt:leading-(--line-height-tight)"),
    });
    new ToggleComponent(row)
      .setValue(this.#session.includesMatch)
      .onChange((value) => void this.#session.includeMatch(value));
  }
  #partials(container: HTMLElement): void {
    const plan = this.#plan.partials;
    if (plan.length === 0) return;
    const group = container.createDiv({
      cls: cn("zt:flex zt:flex-col zt:gap-2"),
    });
    const { summaries, conflicts } = profileImportPartials(plan);
    for (const text of summaries)
      group.createEl("p", { cls: NOTE_CLASS, text });
    for (const name of conflicts) {
      const row = group.createDiv({
        cls: cn("zt:flex zt:items-center zt:justify-between zt:gap-3"),
      });
      row.createSpan({
        text: m.profile_import_partial_replace({ name }),
        cls: cn("zt:text-sm zt:leading-(--line-height-tight)"),
      });
      new ToggleComponent(row)
        .setValue(this.#session.replacesPartial(name))
        .onChange((value) => void this.#session.replacePartial(name, value));
    }
  }

  async #save(): Promise<void> {
    const profile = await this.#session.save();
    if (!profile) return;
    this.#decision.resolve(profile);
    this.close();
    new BaseNotice(profileImportNotice(profile));
  }

  override onClose(): void {
    this.#session.close();
    this.#decision.resolve(undefined);
    this.contentEl.empty();
  }
}

export function profileImportPartials(plan: PreparedProfileImport["partials"]) {
  const names = (verdict: (typeof plan)[number]["verdict"]) =>
    plan
      .filter((partial) => partial.verdict === verdict)
      .map((partial) => partial.name);
  const summaries: string[] = [];
  for (const [verdict, message] of [
    ["write", m.profile_import_partials],
    ["refused", m.profile_import_partials_refused],
    ["other-case", m.profile_import_partials_other_case],
  ] as const) {
    const matching = names(verdict);
    if (matching.length > 0)
      summaries.push(message({ names: matching.join(", ") }));
  }
  return { summaries, conflicts: names("conflict") };
}

export function profileImportNotice(
  profile: Pick<LiteratureNoteProfile, "label">,
): string {
  return m.notice_profile_imported({ label: profile.label });
}
