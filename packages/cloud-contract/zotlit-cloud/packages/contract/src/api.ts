import { Schema } from "effect";
import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";

import {
  AccountId,
  RetryClass,
  Timestamp,
  opaqueId,
  resource,
  singleton,
  withConventions,
} from "./conventions.ts";
import { FileNotReadable, PlanRequired, ResourceMissing } from "./errors.ts";
import { BearerAuth, RequiredScopes } from "./middleware.ts";
import { WEBDAV_SCOPE } from "./oauth.ts";

export const Account = resource("account", AccountId, {
  email: Schema.String,
  name: Schema.String,
  plan_ends_at: Schema.NullOr(Timestamp),
});
export type Account = typeof Account.Type;

export const Plan = singleton("plan", { ends_at: Timestamp });
export type Plan = typeof Plan.Type;

// The WebDAV user name: a random public id that the server makes.
export const WebdavUserName = opaqueId("WebdavUserName");
export type WebdavUserName = typeof WebdavUserName.Type;

// What Zotero needs for its WebDAV settings. The server makes the password and
// keeps only its hash, so this answer is the one time that it is shown.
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

// A Zotero attachment key, in the alphabet of Zotero.Utilities.generateObjectKey.
export const AttachmentKey = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[23456789ABCDEFGHIJKLMNPQRSTUVWXYZ]{8}$/u)),
  Schema.brand("AttachmentKey"),
);
export type AttachmentKey = typeof AttachmentKey.Type;

// The PDF of one attachment in ZotLit Cloud. The url reads it with GET and
// Range until expires_at; then the client asks for the file again.
export const AttachmentFile = resource("file", AttachmentKey, {
  url: Schema.String,
  expires_at: Timestamp,
  size: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  md5: Schema.String,
  name: Schema.String,
});
export type AttachmentFile = typeof AttachmentFile.Type;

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

// A repeat makes a second credential. The lost one has a password that no one
// knows, so it gives no access; the account site lists it to remove.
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

// The plugin reads a file only while the plan is active: the export month
// after the plan is for Zotero and the export page.
export class FilesGroup extends HttpApiGroup.make("files")
  .add(
    HttpApiEndpoint.get("retrieve", "/files/:id", {
      params: { id: AttachmentKey },
      success: AttachmentFile,
      error: [PlanRequired, ResourceMissing, FileNotReadable],
    }).annotate(RequiredScopes, ["profile"]),
  )
  .middleware(BearerAuth) {}

export class ZotlitApi extends withConventions(
  HttpApi.make("zotlit-api")
    .add(AccountGroup)
    .add(WebdavCredentialsGroup)
    .add(FilesGroup),
) {}
