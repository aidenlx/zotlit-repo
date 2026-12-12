import { Redacted, Context, DateTime, Effect } from "effect";
import { HttpEffect, HttpServerResponse } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import type { LibraryStatus, ZoteroAccess } from "./api.ts";
import {
  Account,
  AttachmentFile,
  Library,
  Plan,
  WebdavCredential,
  WebdavUserName,
  ZoteroConnection,
  ZoteroKeyCheck,
  ZotlitApi,
} from "./api.ts";
import { AccountId } from "./conventions.ts";
import type { ServiceUnavailable } from "./errors.ts";
import {
  FileNotReadable,
  LibraryTooLarge,
  PlanRequired,
  RateLimited,
  ResourceMissing,
  Unauthorized,
  ZoteroKeyRefused,
  ZoteroNotConnected,
  ZoteroUnavailable,
} from "./errors.ts";
import { CurrentAccount } from "./middleware.ts";

interface DirectoryEntry {
  readonly account: {
    readonly id: string;
    readonly name: Redacted.Redacted<string>;
    readonly email: Redacted.Redacted<string>;
  };
  readonly planUntil: DateTime.Utc | null;
  readonly storage: {
    readonly usedBytes: number;
    readonly quotaBytes: number;
  } | null;
}

export class AccountDirectory extends Context.Service<
  AccountDirectory,
  {
    readonly find: (
      id: string,
    ) => Effect.Effect<DirectoryEntry | undefined, ServiceUnavailable>;
  }
>()("zotlit/contract/AccountDirectory") {}

export interface MintedWebdavCredential {
  readonly userName: string;
  readonly secret: Redacted.Redacted<string>;
  readonly created: DateTime.Utc;
}

// Why the server makes no credential: the account no longer exists, or it has
// no plan and is past the export month after its plan.
export type WebdavMintRefusal = "AccountMissing" | "PlanRequired";

export class WebdavCredentials extends Context.Service<
  WebdavCredentials,
  {
    readonly url: string;
    readonly mint: (request: {
      readonly accountId: string;
      readonly name: string;
    }) => Effect.Effect<
      MintedWebdavCredential | WebdavMintRefusal,
      ServiceUnavailable
    >;
  }
>()("zotlit/contract/WebdavCredentials") {}

export interface LocatedFile {
  readonly url: string;
  readonly expiresAt: DateTime.Utc;
  readonly size: number;
  readonly md5: string;
  readonly name: string;
}

// Why the api gives no address: the plan is not active, ZotLit Cloud holds no
// file for the key, or it holds the attachment as a ZIP of several files.
export type FileRefusal = "PlanRequired" | "NotStored" | "NotReadable";

export class AttachmentFiles extends Context.Service<
  AttachmentFiles,
  {
    readonly locate: (request: {
      readonly accountId: string;
      readonly key: string;
    }) => Effect.Effect<LocatedFile | FileRefusal, ServiceUnavailable>;
  }
>()("zotlit/contract/AttachmentFiles") {}

export interface ConnectedZotero {
  readonly userId: number;
  readonly userName: string;
  readonly key: Redacted.Redacted<string>;
  readonly access: ZoteroAccess;
}

export type ZoteroConnectionRefusal = "NotConnected" | "Refused";

export interface ZoteroKeyCheckWait {
  readonly retryAfterSeconds: number;
}

export type ZoteroKeyCheckOutcome =
  | "Active"
  | "Refused"
  | "NotConnected"
  | "ZoteroUnavailable"
  | ZoteroKeyCheckWait;

export class ZoteroConnections extends Context.Service<
  ZoteroConnections,
  {
    readonly read: (
      accountId: string,
    ) => Effect.Effect<
      ConnectedZotero | ZoteroConnectionRefusal,
      ServiceUnavailable
    >;
    readonly check: (
      accountId: string,
    ) => Effect.Effect<ZoteroKeyCheckOutcome, ServiceUnavailable>;
  }
>()("zotlit/contract/ZoteroConnections") {}

export interface LibraryState {
  readonly status: Exclude<LibraryStatus, "unknown">;
  readonly syncedAt: DateTime.Utc | null;
  readonly libraries: ReadonlyArray<{
    readonly type: "user" | "group";
    readonly id: number;
    readonly version: number;
  }>;
  readonly reason: string | null;
}

export type LibrarySyncRefusal =
  | "PlanRequired"
  | "NotConnected"
  | { readonly retryAfterSeconds: number | undefined }
  | { readonly items: number; readonly limit: number };

export class CloudLibrary extends Context.Service<
  CloudLibrary,
  {
    readonly read: (
      accountId: string,
    ) => Effect.Effect<LibraryState | "PlanRequired", ServiceUnavailable>;
    readonly startSync: (
      accountId: string,
    ) => Effect.Effect<LibraryState | LibrarySyncRefusal, ServiceUnavailable>;
  }
>()("zotlit/contract/CloudLibrary") {}

const libraryOf = (state: LibraryState) =>
  Library.make({
    status: state.status,
    synced_at: state.syncedAt && DateTime.toDateUtc(state.syncedAt),
    libraries: state.libraries,
    reason: state.reason,
  });

const fileRefusals = (pricingUrl: string) =>
  ({
    PlanRequired: () => PlanRequired.make({ pricing_url: pricingUrl }),
    NotStored: () => ResourceMissing.make({}),
    NotReadable: () => FileNotReadable.make({}),
  }) satisfies Record<FileRefusal, () => unknown>;

export const accountHandlers = (pricingUrl: string) =>
  HttpApiBuilder.group(ZotlitApi, "account", (handlers) => {
    const currentAccount = Effect.gen(function* () {
      const { accountId } = yield* CurrentAccount;
      const directory = yield* AccountDirectory;
      const entry = yield* directory.find(accountId);
      if (!entry) return yield* Unauthorized.make({});
      return entry;
    });
    return handlers
      .handle("retrieve", () =>
        Effect.map(currentAccount, ({ account, planUntil, storage }) =>
          Account.make({
            id: AccountId.make(account.id),
            email: Redacted.value(account.email),
            name: Redacted.value(account.name),
            plan_ends_at: planUntil && DateTime.toDateUtc(planUntil),
            storage: storage && {
              used_bytes: storage.usedBytes,
              quota_bytes: storage.quotaBytes,
            },
          }),
        ),
      )
      .handle("plan", () =>
        Effect.gen(function* () {
          const { planUntil } = yield* currentAccount;
          if (planUntil === null)
            return yield* PlanRequired.make({ pricing_url: pricingUrl });
          return Plan.make({ ends_at: DateTime.toDateUtc(planUntil) });
        }),
      );
  });

export const webdavCredentialHandlers = (pricingUrl: string) =>
  HttpApiBuilder.group(ZotlitApi, "webdavCredentials", (handlers) =>
    handlers.handle("create", ({ payload: { name } }) =>
      Effect.gen(function* () {
        const { accountId } = yield* CurrentAccount;
        const credentials = yield* WebdavCredentials;
        const minted = yield* credentials.mint({ accountId, name });
        if (minted === "AccountMissing") return yield* Unauthorized.make({});
        if (minted === "PlanRequired")
          return yield* PlanRequired.make({ pricing_url: pricingUrl });
        return WebdavCredential.make({
          id: WebdavUserName.make(minted.userName),
          name,
          url: credentials.url,
          password: minted.secret,
          created: DateTime.toDateUtc(minted.created),
        });
      }),
    ),
  );

export const fileHandlers = (pricingUrl: string) =>
  HttpApiBuilder.group(ZotlitApi, "files", (handlers) =>
    handlers.handle("retrieve", ({ params: { id } }) =>
      Effect.gen(function* () {
        const { accountId } = yield* CurrentAccount;
        const files = yield* AttachmentFiles;
        const located = yield* files.locate({ accountId, key: id });
        if (typeof located === "string")
          return yield* fileRefusals(pricingUrl)[located]();
        return AttachmentFile.make({
          id,
          url: located.url,
          expires_at: DateTime.toDateUtc(located.expiresAt),
          size: located.size,
          md5: located.md5,
          name: located.name,
        });
      }),
    ),
  );

const NO_STORE = HttpEffect.appendPreResponseHandler((_request, response) =>
  Effect.succeed(
    HttpServerResponse.setHeader(response, "cache-control", "no-store"),
  ),
);

const retryAfter = (seconds: number) =>
  HttpEffect.appendPreResponseHandler((_request, response) =>
    Effect.succeed(
      HttpServerResponse.setHeader(response, "retry-after", String(seconds)),
    ),
  );

const keyCheckRefusals = {
  NotConnected: () => ZoteroNotConnected.make({}),
  ZoteroUnavailable: () => ZoteroUnavailable.make({}),
} satisfies Record<
  Exclude<ZoteroKeyCheckOutcome, "Active" | "Refused" | ZoteroKeyCheckWait>,
  () => unknown
>;

export const zoteroConnectionHandlers = HttpApiBuilder.group(
  ZotlitApi,
  "zoteroConnection",
  (handlers) =>
    handlers
      .handle("retrieve", () =>
        Effect.gen(function* () {
          yield* NO_STORE;
          const { accountId } = yield* CurrentAccount;
          const connections = yield* ZoteroConnections;
          const connection = yield* connections.read(accountId);
          if (connection === "NotConnected")
            return yield* ZoteroNotConnected.make({});
          if (connection === "Refused") return yield* ZoteroKeyRefused.make({});
          return ZoteroConnection.make({
            user_id: connection.userId,
            user_name: connection.userName,
            key: connection.key,
            access: connection.access,
            status: "active",
          });
        }),
      )
      .handle("check", () =>
        Effect.gen(function* () {
          const { accountId } = yield* CurrentAccount;
          const connections = yield* ZoteroConnections;
          const outcome = yield* connections.check(accountId);
          if (typeof outcome === "object") {
            yield* retryAfter(outcome.retryAfterSeconds);
            return yield* RateLimited.make({});
          }
          if (outcome === "Active" || outcome === "Refused")
            return ZoteroKeyCheck.make({
              status: outcome === "Active" ? "active" : "refused",
            });
          return yield* keyCheckRefusals[outcome]();
        }),
      ),
);
const syncRefusal = (refusal: Exclude<LibrarySyncRefusal, "PlanRequired">) => {
  if (refusal === "NotConnected")
    return Effect.fail(ZoteroNotConnected.make({}));
  if ("retryAfterSeconds" in refusal)
    return Effect.andThen(
      refusal.retryAfterSeconds === undefined
        ? Effect.void
        : retryAfter(refusal.retryAfterSeconds),
      Effect.fail(RateLimited.make({})),
    );
  return Effect.fail(
    LibraryTooLarge.make({
      item_count: refusal.items,
      item_limit: refusal.limit,
    }),
  );
};

export const libraryHandlers = (pricingUrl: string) =>
  HttpApiBuilder.group(ZotlitApi, "library", (handlers) =>
    handlers
      .handle("retrieve", () =>
        Effect.gen(function* () {
          const { accountId } = yield* CurrentAccount;
          const state = yield* (yield* CloudLibrary).read(accountId);
          if (state === "PlanRequired")
            return yield* PlanRequired.make({ pricing_url: pricingUrl });
          return libraryOf(state);
        }),
      )
      .handle("sync", () =>
        Effect.gen(function* () {
          const { accountId } = yield* CurrentAccount;
          const state = yield* (yield* CloudLibrary).startSync(accountId);
          if (state === "PlanRequired")
            return yield* PlanRequired.make({ pricing_url: pricingUrl });
          if (typeof state === "string" || !("status" in state))
            return yield* syncRefusal(state);
          return libraryOf(state);
        }),
      ),
  );
