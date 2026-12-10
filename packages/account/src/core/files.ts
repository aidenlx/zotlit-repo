import type { Effect } from "effect";

import type {
  FileIdentity,
  FileUnavailableReason,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";

import type { AccountApiError } from "./api.ts";

export interface LocatedFile extends FileIdentity {
  readonly url: string;
  readonly expiresAt: number;
  readonly name: string;
}

export type CloudFileReason = Extract<
  FileUnavailableReason,
  {
    readonly kind:
      | "not-in-source"
      | "several-files"
      | "plan-required"
      | "offline";
  }
>;

export type FileLocation =
  | { readonly kind: "located"; readonly file: LocatedFile }
  | { readonly kind: "unavailable"; readonly reason: CloudFileReason };

export interface AccountFiles {
  locate(key: string): Effect.Effect<FileLocation, AccountApiError>;
}
