import type {
  Md5,
  SourceReadFailed,
  WholeSource,
} from "#worker/attachment-file/source.ts";
import type { Effect, Redacted } from "effect";

/**
 * The most bytes that one request for a part of a ZIP asks for. Obsidian's
 * requestUrl holds a whole answer in memory, about five times over on
 * Android, and ends the app above 32 MiB on a Pixel 7a; a request costs about
 * 0.5 s before its first byte on both phones. 4 MiB keeps one answer at an
 * eighth of that limit and spends that wait on twice the bytes of 2 MiB.
 */
export const WEBDAV_RANGE_BYTES = 4 * 1024 * 1024;

/**
 * The `zotero/` folder of the user's WebDAV address, where Zotero writes
 * `<KEY>.prop` and `<KEY>.zip`: an absolute `http:` or `https:` address
 * with no user, password, query or fragment, that ends in one `zotero/`.
 */
export type WebDavRoot = string & { readonly WebDavRoot: unique symbol };

/** The address that the user entered, read as Zotero reads it, or why it is none. */
export type WebDavAddress =
  | {
      readonly kind: "root";
      readonly root: WebDavRoot;
      /** `http:`: the password travels unencrypted. */
      readonly clearText: boolean;
    }
  | { readonly kind: "empty" | "not-absolute" | "credentials" | "malformed" };

/** What the source sends to the user's server: the folder and Basic credentials. */
export interface WebDavAccess {
  readonly root: WebDavRoot;
  readonly user: Redacted.Redacted<string>;
  readonly password: Redacted.Redacted<string>;
}

/** A value of the WebDAV source that this device lacks. */
export type WebDavSetup = "address" | "user" | "password";

/** What `<KEY>.prop` says of the file: its md5 when Zotero wrote one, and its mtime. */
export interface PropFile {
  readonly md5: Md5 | null;
  readonly mtime: number;
}

/** What the replica knows of an attachment of My Library before any request. */
export interface WebDavAttachment {
  readonly key: string;
  /** Zotero's link mode; only an imported file or URL has a synced file. */
  readonly linkMode: number | null;
  /** The md5 and size of the file that the replica names; `null`: none. */
  readonly file: { readonly md5: Md5; readonly size: number | null } | null;
  /** The file name, shown as the title of the tab. */
  readonly name: string;
}

/** Why the WebDAV source has no file to read for one attachment. */
export type WebDavReason =
  | { readonly kind: "not-in-source" | "offline" | "several-files" }
  | {
      readonly kind: "over-size-limit";
      readonly size: number | null;
      readonly limit: number;
    }
  /** 401 or 403 to the user name and password: Basic, or no challenge. */
  | { readonly kind: "webdav-refused" }
  /** 401 whose challenge offers only Digest. */
  | { readonly kind: "webdav-digest" }
  | { readonly kind: "untrusted-certificate" }
  /** A server that sends no part of a file, and a ZIP over the whole-file limit. */
  | { readonly kind: "no-range"; readonly size: number; readonly limit: number }
  | { readonly kind: "unreadable-zip" }
  /** `.prop` names another md5 than the replica: the replica is older than the server. */
  | { readonly kind: "file-changed" };

export type WebDavAnswer =
  | {
      readonly kind: "file";
      readonly source: WholeSource;
      readonly name: string;
    }
  | { readonly kind: "unavailable"; readonly reason: WebDavReason };

export interface WebDav {
  /**
   * The whole source of the attachment's file on the user's WebDAV server,
   * or why there is none. It reads `<KEY>.prop`, the size of `<KEY>.zip`
   * and the end of the ZIP, and plans the read of its entry; its download
   * reads the entry in ranges and hands the file on in order.
   */
  locate(
    access: WebDavAccess,
    attachment: WebDavAttachment,
  ): Effect.Effect<WebDavAnswer, SourceReadFailed>;
}
