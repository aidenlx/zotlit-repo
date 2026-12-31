import type { App } from "obsidian";
import { FuzzySuggestModal } from "obsidian";

import { DEFAULT_PROFILE } from "@zotlit/obsidian-kit/profile-stamp.ts";
import type { ProfileSelector } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { LiteratureNoteProfile } from "./service.ts";

interface ShareableProfile {
  readonly id: ProfileSelector;
  readonly label: string;
}

export class ShareProfileSuggest extends FuzzySuggestModal<ShareableProfile> {
  readonly #profiles: ShareableProfile[];
  readonly #settle: (selector: ProfileSelector | undefined) => void;

  constructor(
    app: App,
    profiles: readonly LiteratureNoteProfile[],
    settle: (selector: ProfileSelector | undefined) => void,
  ) {
    super(app);
    this.#profiles = [
      ...profiles,
      { id: DEFAULT_PROFILE, label: m.settings_profile_default_name() },
    ];
    this.#settle = settle;
    this.setPlaceholder(m.command_share_profile_name());
  }

  override getItems(): ShareableProfile[] {
    return this.#profiles;
  }

  override getItemText({ label }: ShareableProfile): string {
    return label;
  }

  override onChooseItem({ id }: ShareableProfile): void {
    this.#settle(id);
  }

  override onClose(): void {
    queueMicrotask(() => this.#settle(undefined));
  }
}
