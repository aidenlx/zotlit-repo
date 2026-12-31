import type {
  CreationProfileSelection,
  ProfilePreview,
} from "#obsidian/note-feature/types.ts";
import type { App } from "obsidian";
import { Scope, SuggestModal, prepareSimpleSearch } from "obsidian";

import { citationStyleLabel } from "@zotlit/citations/core/pandoc/citation-style.ts";
import type { InstalledCslStyle } from "@zotlit/citations/core/pandoc/csl-style.ts";
import { holdScopeWhileFocused } from "@zotlit/obsidian-kit/focus-scope.ts";
import type { FocusScope } from "@zotlit/obsidian-kit/focus-scope.ts";
import { DEFAULT_PROFILE } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export interface LiteratureNoteProfileChoice {
  id: ProfileSelector;
  label: string;
  detail?: string;
  path?: string;
  unavailable?: string;
  preselected?: boolean;
  current?: boolean;
  candidate?: "item" | "batch";
  source?: CreationProfileSelection["source"];
  reason?: string;
  problem?: string;
}

export interface ProfileDialogPick {
  readonly action: "new" | "import";
}

export type ProfilePick = LiteratureNoteProfileChoice | ProfileDialogPick;

type ProfilePickerRow =
  | LiteratureNoteProfileChoice
  | { action: "new"; label: string };

interface ProfilePickerOptions {
  preselected?: ProfileSelector;
  candidates?: readonly ProfileSelector[];
  matchContext?: "item" | "batch";
  current?: ProfileSelector;
  source?: CreationProfileSelection["source"];
  reason?: string;
  problem?: string;
  previews?: readonly ProfilePreview[];
  styles?: readonly InstalledCslStyle[];
}

const PROFILE_BADGE_CLASS = lazyClasses(() =>
  cn(
    "zt:rounded-sm zt:bg-muted zt:px-1.5 zt:py-0.5 zt:text-xs zt:leading-tight zt:whitespace-nowrap zt:text-muted-foreground",
  ),
);

const PROFILE_NOTE_CLASS = lazyClasses(() => cn("zt:text-xs zt:leading-tight"));

export function profilePickerChoices(
  options: ProfilePickerOptions & { previews: readonly ProfilePreview[] },
): LiteratureNoteProfileChoice[] {
  const choices = options.previews.map((preview) =>
    profilePreviewChoice(preview, { styles: options.styles }),
  );
  for (const choice of choices) {
    choice.candidate = options.candidates?.includes(choice.id)
      ? (options.matchContext ?? "item")
      : undefined;
    choice.preselected =
      (options.candidates?.length ?? 0) > 0
        ? choice.candidate !== undefined
        : choice.id === (options.preselected ?? DEFAULT_PROFILE);
    choice.current = choice.id === options.current;
    choice.source = choice.preselected ? options.source : undefined;
    choice.reason = choice.preselected ? options.reason : undefined;
    choice.problem = choice.preselected ? options.problem : undefined;
  }
  choices.sort((a, b) => Number(b.preselected) - Number(a.preselected));
  return choices;
}

export function openLiteratureNoteProfile(
  app: App,
  options: ProfilePickerOptions & {
    previews: readonly ProfilePreview[];
    canImport: boolean;
  },
  resolve: (pick: ProfilePick | undefined) => void,
): { close(): void } {
  const modal = new LiteratureNoteProfileModal(app, {
    ...options,
    resolve,
  });
  modal.open();
  return modal;
}

class LiteratureNoteProfileModal extends SuggestModal<ProfilePickerRow> {
  readonly #choices: LiteratureNoteProfileChoice[];
  readonly #resolve: (pick: ProfilePick | undefined) => void;
  readonly #canImport: boolean;
  #settled = false;
  #importKeys: FocusScope | null = null;

  constructor(
    app: App,
    options: ProfilePickerOptions & {
      previews: readonly ProfilePreview[];
      canImport: boolean;
      resolve: (pick: ProfilePick | undefined) => void;
    },
  ) {
    super(app);
    this.#choices = profilePickerChoices(options);
    if (
      options.problem &&
      !this.#choices.some(({ preselected }) => preselected)
    )
      this.resultContainerEl.before(
        this.modalEl.createDiv({
          text: options.problem,
          cls: cn("zt:px-6 zt:py-2 zt:text-sm zt:text-(--text-warning)"),
          attr: { role: "status" },
        }),
      );
    this.#resolve = options.resolve;
    this.#canImport = options.canImport;
    this.setPlaceholder(
      (options.candidates?.length ?? 0) > 0
        ? m.modal_profile_overlap_placeholder()
        : m.modal_profile_choose_placeholder(),
    );
    this.setInstructions([
      { command: "↑↓", purpose: m.instruction_navigate() },
      { command: "↵", purpose: m.instruction_select() },
      { command: "esc", purpose: m.instruction_dismiss() },
    ]);
  }

  override getSuggestions(query: string): ProfilePickerRow[] {
    const trimmed = query.trim();
    const search = prepareSimpleSearch(trimmed);
    const profiles = trimmed
      ? this.#choices.filter(({ label }) => search(label) !== null)
      : this.#choices;
    return [...profiles, { action: "new", label: m.modal_profile_new() }];
  }

  override renderSuggestion(choice: ProfilePickerRow, el: HTMLElement): void {
    if ("action" in choice) {
      el.addClass("mod-complex");
      el.createDiv({
        text: choice.label,
        cls: cn("suggestion-content zt:min-w-0"),
      });
      if (!this.#canImport) return;
      const button = el.createDiv("suggestion-aux").createEl("button", {
        text: m.profile_import_from_text_file(),
      });
      button.addEventListener("keydown", (event) => {
        if (event.key === " ") event.stopPropagation();
      });
      this.#holdButtonKeys(button);
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.#settled = true;
        this.close();
        this.#resolve({ action: "import" });
      });
    } else renderProfileChoice(choice, el);
  }

  override onChooseSuggestion(choice: ProfilePickerRow): void {
    this.#settled = true;
    if ("action" in choice) this.#resolve({ action: "new" });
    else this.#resolve(choice.unavailable ? undefined : choice);
  }

  #holdButtonKeys(button: HTMLButtonElement): void {
    const scope = new Scope(this.scope);
    scope.register([], "Enter", () => {
      button.click();
      return false;
    });
    this.#importKeys?.[Symbol.dispose]();
    this.#importKeys = holdScopeWhileFocused(button, scope, {
      keymap: this.app.keymap,
    });
  }

  override onClose(): void {
    this.#importKeys?.[Symbol.dispose]();
    this.#importKeys = null;
    queueMicrotask(() => {
      if (!this.#settled) this.#resolve(undefined);
    });
  }
}

export function profilePreviewChoice(
  preview: ProfilePreview,
  options: { styles?: readonly InstalledCslStyle[] } = {},
): LiteratureNoteProfileChoice {
  return {
    id: preview.selector,
    label: preview.label ?? m.settings_profile_default_name(),
    detail: m.settings_profile_display({
      folder: preview.folder || m.modal_profile_root_folder(),
      style: citationStyleLabel(preview.citationStyle, options.styles),
      document: preview.document ?? m.settings_profile_document_builtin(),
    }),
    path: preview.path,
    unavailable: preview.unavailable,
  };
}

export function profileChoiceBadges(
  choice: LiteratureNoteProfileChoice,
): string[] {
  const badges: string[] = [];
  if (choice.preselected) {
    if (choice.candidate === "batch")
      badges.push(m.modal_profile_match_batch_candidate());
    else if (choice.candidate === "item")
      badges.push(m.modal_profile_match_candidate());
    else
      badges.push(
        choice.current
          ? m.modal_profile_current()
          : m.modal_profile_preselected(),
      );
  }
  if (choice.source === "headless") badges.push(m.modal_profile_source_link());
  if (choice.source === "match" && choice.reason) badges.push(choice.reason);
  return badges;
}

export function renderProfileChoice(
  choice: LiteratureNoteProfileChoice,
  el: HTMLElement,
): void {
  el.classList.add(cn("zt:flex"), cn("zt:flex-col"), cn("zt:gap-0.5"));
  el.setAttribute("data-profile-selector", choice.id);
  const label = el.createDiv({
    text: choice.label,
    cls: cn("zt:flex zt:flex-wrap zt:items-center zt:gap-x-2 zt:gap-y-1"),
  });
  for (const text of profileChoiceBadges(choice))
    label.createSpan({ text, cls: PROFILE_BADGE_CLASS() });
  if (choice.problem)
    el.createDiv({
      text: choice.problem,
      cls: cn(PROFILE_NOTE_CLASS(), "zt:text-(--text-warning)"),
    });
  if (choice.detail)
    el.createDiv({
      text: choice.detail,
      cls: cn(PROFILE_NOTE_CLASS(), "zt:text-muted-foreground"),
    });
  if (choice.path)
    el.createDiv({
      text: choice.path,
      cls: cn(
        PROFILE_NOTE_CLASS(),
        "zt:font-mono zt:whitespace-pre-line zt:text-muted-foreground",
      ),
    });
  if (choice.unavailable) {
    el.setAttribute("aria-disabled", "true");
    el.addClass("mod-downranked");
    el.createDiv({
      text: choice.unavailable,
      cls: cn(PROFILE_NOTE_CLASS(), "zt:text-destructive"),
    });
  }
}
