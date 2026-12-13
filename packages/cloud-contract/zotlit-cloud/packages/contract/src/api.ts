import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import {
  AccountId,
  RetryClass,
  Timestamp,
  opaqueId,
  openEnum,
  resource,
  singleton,
  withConventions,
} from "./conventions.ts";
import {
  FileNotReadable,
  LibraryTooLarge,
  PlanRequired,
  RateLimited,
  ResourceMissing,
  ZoteroKeyRefused,
  ZoteroNotConnected,
  ZoteroUnavailable,
} from "./errors.ts";
import { AllowedClients, BearerAuth, RequiredScopes } from "./middleware.ts";
import { OAUTH_CLIENT_ID, WEBDAV_SCOPE } from "./oauth.ts";

const ByteCount = Schema.Int.pipe(
  Schema.check(Schema.isGreaterThanOrEqualTo(0)),
);

/**
 * The bytes of the Zotero files that the account keeps in ZotLit Cloud and the
 * quota of its plan. used_bytes can be above quota_bytes.
 */
export const StorageUsage = Schema.Struct({
  used_bytes: ByteCount,
  quota_bytes: ByteCount,
});
export type StorageUsage = typeof StorageUsage.Type;

/**
 * storage is null when the account has no plan and no export month after one.
 * An api older than the field omits it.
 */
export const Account = resource("account", AccountId, {
  email: Schema.String,
  name: Schema.String,
  plan_ends_at: Schema.NullOr(Timestamp),
  storage: Schema.optionalKey(Schema.NullOr(StorageUsage)),
});
export type Account = typeof Account.Type;

export const Plan = singleton("plan", { ends_at: Timestamp });
export type Plan = typeof Plan.Type;

export const WebdavUserName = opaqueId("WebdavUserName");
export type WebdavUserName = typeof WebdavUserName.Type;

/**
 * What Zotero needs for its WebDAV settings. The server makes the password and
 * keeps only its hash, so this answer is the one time that it is shown.
 */
export const WebdavCredential = resource("webdav_credential", WebdavUserName, {
  name: Schema.String,
  url: Schema.String,
  password: Schema.RedactedFromValue(Schema.String),
  created: Timestamp,
});
export type WebdavCredential = typeof WebdavCredential.Type;

export const WebdavCredentialCreate = Schema.Struct({
  name: Schema.String.pipe(
    Schema.check(
      Schema.isTrimmed(),
      Schema.isMinLength(1),
      Schema.isMaxLength(100),
    ),
  ),
});
export type WebdavCredentialCreate = typeof WebdavCredentialCreate.Type;

/** A Zotero attachment key, in the alphabet of Zotero.Utilities.generateObjectKey. */
export const AttachmentKey = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u)),
  Schema.brand("AttachmentKey"),
);
export type AttachmentKey = typeof AttachmentKey.Type;

/**
 * The PDF of one attachment in ZotLit Cloud. The url reads it with GET and
 * Range until expires_at; then the client asks for the file again.
 */
export const AttachmentFile = resource("file", AttachmentKey, {
  url: Schema.String,
  expires_at: Timestamp,
  size: ByteCount,
  md5: Schema.String,
  name: Schema.String,
});
export type AttachmentFile = typeof AttachmentFile.Type;

export const FileLocate = Schema.Struct({ file: AttachmentKey });
export type FileLocate = typeof FileLocate.Type;

export const storedBaseName = (stored: string, attachmentKey: string) => {
  const last = stored.split(/[/\\]/u).at(-1) ?? "";
  return last === "" || last === "." || last === ".." ? attachmentKey : last;
};

export const LibraryStatus = openEnum(
  "not_connected",
  "refused",
  "none",
  "reset",
  "syncing",
  "ready",
  "failed",
);
export type LibraryStatus = typeof LibraryStatus.Type;

/**
 * The copy of the Zotero libraries of the account in ZotLit Cloud.
 * `synced_at` and `libraries` describe the last copy that finished; a copy
 * that syncs again keeps them. `reason` says why the last copy failed, or
 * why the copy must be made again (`reset`).
 */
export const Library = singleton("library", {
  status: LibraryStatus,
  synced_at: Schema.NullOr(Timestamp),
  libraries: Schema.Array(
    Schema.Struct({
      type: openEnum("user", "group"),
      id: Schema.Int,
      version: Schema.Int,
    }),
  ),
  reason: Schema.NullOr(Schema.String),
});
export type Library = typeof Library.Type;

export const LibrarySync = Schema.Struct({});
export type LibrarySync = typeof LibrarySync.Type;

const granted = Schema.optionalKey(Schema.Boolean);

/**
 * The access of the key as Zotero reports it at GET /keys/current. A key of
 * `groups` is a group id, or `all` for each group of the Zotero user.
 */
export const ZoteroAccess = Schema.Struct({
  user: Schema.optionalKey(
    Schema.Struct({
      library: granted,
      notes: granted,
      files: granted,
      write: granted,
    }),
  ),
  groups: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ library: granted, write: granted }),
    ),
  ),
});
export type ZoteroAccess = typeof ZoteroAccess.Type;

/**
 * The Zotero key of the account. The device keeps it in memory only and sends
 * it to api.zotero.org itself.
 */
export const ZoteroConnection = singleton("zotero_connection", {
  user_id: Schema.Int,
  user_name: Schema.String,
  key: Schema.RedactedFromValue(Schema.String),
  access: ZoteroAccess,
  status: openEnum("active"),
});
export type ZoteroConnection = typeof ZoteroConnection.Type;

export const ZoteroKeyCheck = singleton("zotero_key_check", {
  status: openEnum("active", "refused"),
});
export type ZoteroKeyCheck = typeof ZoteroKeyCheck.Type;

export class AccountGroup extends HttpApiGroup.make("account")
  .add(
    HttpApiEndpoint.get("retrieve", "/account", { success: Account }).annotate(
      RequiredScopes,
      ["profile", "email"],
    ),
  )
  .add(
    HttpApiEndpoint.get("plan", "/plan", {
      success: Plan,
      error: PlanRequired,
    }).annotate(RequiredScopes, ["profile"]),
  )
  .middleware(BearerAuth) {}

/**
 * A repeat makes a second credential. The lost one has a password that no one
 * knows, so it gives no access; the account site lists it to remove.
 */
export class WebdavCredentialsGroup extends HttpApiGroup.make(
  "webdavCredentials",
)
  .add(
    HttpApiEndpoint.post("create", "/webdav_credentials", {
      payload: WebdavCredentialCreate,
      success: WebdavCredential,
      error: PlanRequired,
    })
      .annotate(RequiredScopes, [WEBDAV_SCOPE])
      .annotate(RetryClass, "natural"),
  )
  .middleware(BearerAuth) {}

/**
 * The plugin reads a file only while the plan is active: the export month
 * after the plan is for Zotero and the export page.
 *
 * POST /file_addresses answers as GET /files/:id, with the key in the body: a
 * browser keys its CORS preflight cache by URL, so one URL for every file
 * costs one preflight instead of one for each file. A repeat writes nothing
 * and signs another address. GET /files/:id stays for the plugins that ask
 * with it, until the minimum client version passes them.
 */
export class FilesGroup extends HttpApiGroup.make("files")
  .add(
    HttpApiEndpoint.get("retrieve", "/files/:id", {
      params: { id: AttachmentKey },
      success: AttachmentFile,
      error: [PlanRequired, ResourceMissing, FileNotReadable],
    }).annotate(RequiredScopes, ["profile"]),
  )
  .add(
    HttpApiEndpoint.post("locate", "/file_addresses", {
      payload: FileLocate,
      success: AttachmentFile,
      error: [PlanRequired, ResourceMissing, FileNotReadable],
    })
      .annotate(RequiredScopes, ["profile"])
      .annotate(RetryClass, "natural"),
  )
  .middleware(BearerAuth) {}

/**
 * The cloud copy needs an active plan and a Zotero connection. A sync starts
 * in ZotLit Cloud and the answer is the state at once; a second start while a
 * sync runs joins it, so a repeat is safe.
 */
export class LibraryGroup extends HttpApiGroup.make("library")
  .add(
    HttpApiEndpoint.get("retrieve", "/library", {
      success: Library,
      error: PlanRequired,
    }).annotate(RequiredScopes, ["profile"]),
  )
  .add(
    HttpApiEndpoint.post("sync", "/library_syncs", {
      payload: LibrarySync,
      success: Library,
      error: [PlanRequired, ZoteroNotConnected, LibraryTooLarge, RateLimited],
    })
      .annotate(RequiredScopes, ["profile"])
      .annotate(RetryClass, "natural"),
  )
  .middleware(BearerAuth) {}

/**
 * Only the token of the plugin reads the key: the token of another client of
 * the same account must not get a credential of Zotero. A device that got 403
 * from Zotero asks for a key check: ZotLit Cloud asks Zotero itself and marks
 * the connection refused only when Zotero refuses the key. A repeat converges,
 * as the account has one connection.
 */
export class ZoteroConnectionGroup extends HttpApiGroup.make("zoteroConnection")
  .add(
    HttpApiEndpoint.get("retrieve", "/zotero_connection", {
      success: ZoteroConnection,
      error: [ZoteroNotConnected, ZoteroKeyRefused],
    })
      .annotate(RequiredScopes, ["profile"])
      .annotate(AllowedClients, [OAUTH_CLIENT_ID]),
  )
  .add(
    HttpApiEndpoint.post("check", "/zotero_key_checks", {
      success: ZoteroKeyCheck,
      error: [ZoteroNotConnected, ZoteroUnavailable, RateLimited],
    })
      .annotate(RequiredScopes, ["profile"])
      .annotate(AllowedClients, [OAUTH_CLIENT_ID])
      .annotate(RetryClass, "natural"),
  )
  .middleware(BearerAuth) {}

export class ZotlitApi extends withConventions(
  HttpApi.make("zotlit-api")
    .add(AccountGroup)
    .add(WebdavCredentialsGroup)
    .add(FilesGroup)
    .add(LibraryGroup)
    .add(ZoteroConnectionGroup),
) {}
