import type { ProfileNoteDraft } from "#obsidian/note-feature/service.ts";
import type { ResolvedProfile } from "#obsidian/profile/bindings.ts";
import type {
  LiteratureNoteProfile,
  PreparedProfileImport,
  ProfileImportOptions,
} from "#obsidian/profile/service.ts";
import { Effect } from "effect";

import type { InstalledCslStyle } from "@zotlit/citations/core/pandoc/csl-style.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { isUserStop } from "@zotlit/plugin-kernel/user-cancel.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export function missingImportStyle(
  incoming: string | null,
  styles: readonly Pick<InstalledCslStyle, "id">[] | undefined,
): string | undefined {
  if (incoming === null || !styles) return undefined;
  return styles.some(({ id }) => id === incoming) ? undefined : incoming;
}

type FreshImport = Extract<PreparedProfileImport, { kind: "fresh" }>;
type ReplaceImport = Extract<PreparedProfileImport, { kind: "replace" }>;

interface ImportStatus {
  readonly tone: "muted" | "error";
  readonly message: string;
}

export interface ProfileImportPorts {
  prepareImport(
    source: string,
    options: ProfileImportOptions,
  ): Promise<PreparedProfileImport>;
  previewNote?(
    profile: ResolvedProfile,
    source: string,
  ): Promise<ProfileNoteDraft>;
}

export type ProfileImportState =
  | { readonly kind: "checking" }
  | { readonly kind: "refused" }
  | {
      readonly kind: "ready";
      readonly plan: FreshImport;
      readonly preview: ProfileNoteDraft;
    }
  | { readonly kind: "replace"; readonly plan: ReplaceImport };

export class ProfileImportSession {
  readonly missingStyle: string | undefined;
  readonly #ports: ProfileImportPorts;
  readonly #source: string;
  readonly #onChange: () => void;
  readonly #options: ProfileImportOptions = { includeMatch: true };
  readonly #replacePartials = new Set<string>();
  #state: ProfileImportState;
  #status: ImportStatus | undefined;
  #isSaving = false;
  #isClosed = false;
  #revision = 0;

  constructor(
    ports: ProfileImportPorts,
    {
      source,
      plan,
      styles,
      onChange = () => {},
    }: {
      source: string;
      plan: PreparedProfileImport;
      styles: readonly InstalledCslStyle[] | undefined;
      onChange?: () => void;
    },
  ) {
    this.#ports = ports;
    this.#source = source;
    this.#onChange = onChange;
    if (plan.kind === "replace") {
      this.#state = { kind: "replace", plan };
      return;
    }
    this.#state = { kind: "checking" };
    this.missingStyle = missingImportStyle(
      plan.profile.bindings["citation.references-style"],
      styles,
    );
    if (this.missingStyle) this.#options.citationStyle = null;
  }

  get state(): ProfileImportState {
    return this.#state;
  }

  get status(): ImportStatus | undefined {
    return this.#status;
  }

  get includesMatch(): boolean {
    return this.#options.includeMatch!;
  }

  get canImport(): boolean {
    return (
      !this.#isSaving &&
      (this.#state.kind === "ready" || this.#state.kind === "replace")
    );
  }

  replacesPartial(name: string): boolean {
    return this.#replacePartials.has(name);
  }

  includeMatch(isIncluded: boolean): Promise<void> {
    this.#options.includeMatch = isIncluded;
    return this.check();
  }

  setFolder(folder: string): Promise<void> {
    this.#options.folder = folder || null;
    return this.check();
  }

  setCitationStyle(style: string | null): Promise<void> {
    this.#options.inheritCitationStyle = false;
    this.#options.citationStyle = style;
    return this.check();
  }

  inheritCitationStyle(): Promise<void> {
    this.#options.inheritCitationStyle = true;
    delete this.#options.citationStyle;
    return this.check();
  }

  replacePartial(name: string, isReplaced: boolean): Promise<void> {
    if (isReplaced) this.#replacePartials.add(name);
    else this.#replacePartials.delete(name);
    return this.check();
  }

  async check(): Promise<void> {
    if (this.#state.kind === "replace") return;
    const revision = ++this.#revision;
    const isStale = () => this.#isClosed || revision !== this.#revision;
    this.#set({ kind: "checking" });
    try {
      const plan = await this.#ports.prepareImport(this.#source, {
        ...this.#options,
      });
      if (isStale()) return;
      if (plan.kind === "replace") {
        this.#status = undefined;
        this.#set({ kind: "replace", plan });
        return;
      }
      if (!this.#ports.previewNote)
        throw new Error(m.settings_profile_preview_unavailable());
      const preview = await this.#ports.previewNote(
        plan.profile,
        plan.previewSource({ replacePartials: [...this.#replacePartials] }),
      );
      if (isStale()) return;
      this.#status = preview.refused
        ? { tone: "muted", message: preview.refused.message }
        : undefined;
      this.#set({ kind: "ready", plan, preview });
    } catch (cause) {
      Effect.runSyncWith(logServices)(
        Effect.logDebug("Refused Profile import preview").pipe(
          Effect.annotateLogs({ cause }),
          withLogCategory("setting-tab", "profile-import"),
        ),
      );
      if (isStale()) return;
      this.#status = {
        tone: "error",
        message: Error.isError(cause)
          ? cause.message
          : m.profile_import_invalid(),
      };
      this.#set({ kind: "refused" });
    }
  }

  async save(): Promise<LiteratureNoteProfile | undefined> {
    const state = this.#state;
    if (this.#isSaving || (state.kind !== "ready" && state.kind !== "replace"))
      return undefined;
    this.#isSaving = true;
    this.#onChange();
    try {
      return await state.plan.import({
        includeMatch: this.#options.includeMatch,
        replacePartials: [...this.#replacePartials],
      });
    } catch (cause) {
      if (isUserStop(cause)) return undefined;
      Effect.runSyncWith(logServices)(
        Effect.logError("Failed to write imported Profile").pipe(
          Effect.annotateLogs({ cause }),
          withLogCategory("setting-tab", "profile-import"),
        ),
      );
      this.#status = {
        tone: "error",
        message: Error.isError(cause)
          ? cause.message
          : m.notice_profile_action_failed(),
      };
      this.#isSaving = false;
      this.#onChange();
      return undefined;
    }
  }

  close(): void {
    this.#isClosed = true;
  }

  #set(state: ProfileImportState): void {
    this.#state = state;
    this.#onChange();
  }
}
