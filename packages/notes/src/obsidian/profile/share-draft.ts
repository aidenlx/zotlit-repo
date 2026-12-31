import inc from "semver/functions/inc";

import { isUserStop } from "@zotlit/plugin-kernel/user-cancel.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { PreparedProfileShare, ProfileShareOptions } from "./service.ts";

export type ShareDestination = "clipboard" | "file";

export type ShareOutput = (
  destination: ShareDestination,
  source: string,
) => Promise<void>;

type ShareFields = Required<Omit<ProfileShareOptions, "partials">>;

export type ShareBundle =
  | { readonly state: "ready"; readonly source: string }
  | { readonly state: "refused"; readonly message: string };

/** What the Share dialog edits, and the bundle that the edits make. */
export class ProfileShareDraft {
  readonly #plan: PreparedProfileShare;
  readonly #share: ShareOutput;
  readonly #partials: Set<string>;
  #fields: ShareFields;
  #bundle: ShareBundle;
  #isSending = false;

  constructor(plan: PreparedProfileShare, share: ShareOutput) {
    this.#plan = plan;
    this.#share = share;
    this.#partials = new Set(plan.reachable);
    this.#fields = {
      // oxlint-disable-next-line obsidianmd/no-manifest-version -- the version of the Profile
      version: plan.manifest.version,
      author: plan.manifest.author ?? "",
      description: plan.manifest.description ?? "",
      includeFolders: false,
      includeMatch: true,
    };
    this.#bundle = this.#render();
  }

  get fields(): Readonly<ShareFields> {
    return this.#fields;
  }

  get bundle(): ShareBundle {
    return this.#bundle;
  }

  get nextVersion(): string | null {
    return inc(this.#fields.version, "patch");
  }

  get canSend(): boolean {
    return !this.#isSending && this.#bundle.state === "ready";
  }

  includesPartial(name: string): boolean {
    return this.#partials.has(name);
  }

  edit(change: Partial<ShareFields>): void {
    this.#fields = { ...this.#fields, ...change };
    this.#bundle = this.#render();
  }

  includePartial(name: string, isIncluded: boolean): void {
    if (isIncluded) this.#partials.add(name);
    else this.#partials.delete(name);
    this.#bundle = this.#render();
  }

  async send(destination: ShareDestination): Promise<void> {
    if (this.#isSending || this.#bundle.state === "refused") return;
    this.#isSending = true;
    try {
      await this.#share(destination, this.#bundle.source);
    } catch (error) {
      if (!isUserStop(error)) throw error;
    } finally {
      this.#isSending = false;
    }
  }

  #render(): ShareBundle {
    try {
      return {
        state: "ready",
        source: this.#plan.render({
          ...this.#fields,
          partials: [...this.#partials],
        }),
      };
    } catch (error) {
      return {
        state: "refused",
        message: Error.isError(error)
          ? error.message
          : m.profile_share_failed(),
      };
    }
  }
}
