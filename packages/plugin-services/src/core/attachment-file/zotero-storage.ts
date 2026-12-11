import type {
  AttachmentFileAnswer,
  Md5,
  SourceReadFailed,
} from "#worker/attachment-file/source.ts";
import type { Effect, Redacted } from "effect";
import type { HttpClient } from "effect/http";

import type { SourceReason } from "./file-sync.ts";

/**
 * The largest file that a whole source downloads (decision 5 of the
 * attachment-loading plan): Obsidian's `requestUrl` ends the app above
 * 32 MiB on a Pixel 7a. A source learns the size before the download.
 */
export const WHOLE_FILE_LIMIT = 20 * 1024 * 1024;

/** The library of an attachment, as a Web API path names it. */
export interface ZoteroLibraryRef {
  readonly type: "users" | "groups";
  readonly id: number;
}

/** The Web API key of the online library and the address it reads. */
export interface WebApiAccess {
  readonly apiKey: Redacted.Redacted<string>;
  readonly baseUrl: string;
}

/** What the replica knows of an attachment before any request. */
export interface ZoteroStorageAttachment {
  readonly library: ZoteroLibraryRef;
  readonly key: string;
  /** Zotero's link mode; only an imported file or URL has a stored file. */
  readonly linkMode: number | null;
  /** The md5 and size of the file that the replica names; `null`: none. */
  readonly file: { readonly md5: Md5; readonly size: number | null } | null;
  /** The file name, shown as the title of the tab. */
  readonly name: string;
}

export type ZoteroStorageReason = Extract<
  SourceReason,
  {
    readonly kind:
      | "not-in-source"
      | "over-size-limit"
      | "no-file-access"
      | "rate-limited"
      | "offline";
  }
>;

/** `fetch` as the Web API request sends it. */
export type WebApiFetch = (
  url: URL,
  init: RequestInit & { readonly redirect: "error" },
) => Promise<Response>;

/**
 * How the source reaches Zotero. `fetch` sends the requests that carry the
 * key to the Web API; `files` reads the signed address of the file host,
 * which sends no CORS headers, and carries no key.
 */
export interface ZoteroStorageTransport {
  readonly fetch: WebApiFetch;
  readonly files: HttpClient.HttpClient;
}

export interface ZoteroStorage {
  /**
   * The whole source of the attachment's file in Zotero storage, or why
   * there is none. It downloads nothing; its size comes from the file host.
   */
  locate(
    access: WebApiAccess,
    attachment: ZoteroStorageAttachment,
  ): Effect.Effect<AttachmentFileAnswer<ZoteroStorageReason>, SourceReadFailed>;
}
