import type { Cause, Effect } from "effect";
import { Context } from "effect";
import type { TFile } from "obsidian";

import type {
  ProfileSelector,
  ProfileStamp,
} from "@zotlit/obsidian-kit/profile-stamp.ts";
import type {
  DeferredLoad,
  DeferredOutcome,
} from "@zotlit/plugin-kernel/graph-built.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";

export interface StyleProfile {
  readonly selector: ProfileSelector;
  readonly label: string | undefined;
  readonly bindings: { readonly "citation.references-style": string | null };
}

export type NoteStyleProfile =
  | { readonly ok: true; readonly profile: StyleProfile }
  | { readonly ok: false; readonly stamped: ProfileStamp };

export interface ProfileStyleReader {
  /** The load of the Profiles. `profileOf` needs it to be ready. */
  readonly outcome: DeferredOutcome<unknown, unknown>;
  profileOf(file?: TFile): NoteStyleProfile;
}

export class ProfileStyles extends Context.Service<
  ProfileStyles,
  /** Loads the Profiles of the vault. */
  DeferredLoad<unknown, unknown> & {
    profileOf(
      file?: TFile,
    ): Effect.Effect<NoteStyleProfile, Cause.YieldableError>;
    vaultStyleId(settings: Readonly<Settings>): string | null;
  }
>()("zotlit/pandoc/ProfileStyles") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    ProfileStyles: ProfileStyles;
  }
}
