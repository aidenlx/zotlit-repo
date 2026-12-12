import { Equal, Clock, DateTime, Effect, Layer, Redacted } from "effect";
import { HttpRouter } from "effect/http";

import type { ZoteroAccess } from "./api.ts";
import { storedBaseName } from "./api.ts";
import type { ServiceUnavailable } from "./errors.ts";
import { Unauthorized } from "./errors.ts";
import type { WorkerLine } from "./lines.ts";
import { lineOrigins } from "./lines.ts";
import { OAUTH_CLIENT_ID, isOAuthClientId } from "./oauth.ts";
import {
  AccountDirectory,
  AttachmentFiles,
  TokenVerifier,
  WebdavCredentials,
  ZoteroConnections,
  layerZotlitApi,
} from "./server.ts";
import { FILE_ADDRESS_SECONDS } from "./tokens.ts";

export interface FakeAccount {
  readonly token: string;
  readonly account: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  };
  readonly planUntil?: Date | null;
  readonly scopes?: readonly string[];
  readonly clientId?: string;
  readonly files?: readonly FakeFile[];
  readonly zotero?: FakeZoteroConnection;
}

export interface FakeZoteroConnection {
  readonly userId: number;
  readonly userName: string;
  readonly key: string;
  readonly access: ZoteroAccess;
  readonly status?: "active" | "refused";
  readonly keyCheck?: "accepts" | "refuses" | "silent" | "rate-limited";
}

export interface FakeFile {
  readonly key: string;
  readonly kind: "raw" | "zip";
  readonly md5: string;
  readonly size: number;
  readonly name: string;
}

export interface FakeOptions {
  readonly accounts:
    | readonly FakeAccount[]
    | Effect.Effect<readonly FakeAccount[], ServiceUnavailable>;
  readonly minimumClientVersion: string;
  readonly retryAfterSeconds: number;
  readonly line?: WorkerLine;
  readonly webdavUrl?: string;
  readonly filesUrl?: string;
  readonly quotaBytes?: number;
}

const keepsFiles = (planUntil: Date | null | undefined, now: DateTime.Utc) =>
  planUntil != null &&
  DateTime.isLessThan(
    now,
    DateTime.add(DateTime.fromDateUnsafe(planUntil), { months: 1 }),
  );

const LOWER_BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const randomText = (length: number) =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (byte) => LOWER_BASE32[byte % LOWER_BASE32.length],
  ).join("");

export const layerFake = (options: FakeOptions) => {
  const accounts = Effect.map(
    Effect.isEffect(options.accounts)
      ? options.accounts
      : Effect.succeed(options.accounts),
    (entries) =>
      entries.map(
        ({ account, token, scopes, clientId, planUntil, files, zotero }) => ({
          account: {
            id: account.id,
            email: Redacted.make(account.email),
            name: Redacted.make(account.name),
          },
          token: Redacted.make(token),
          scopes,
          clientId: clientId ?? OAUTH_CLIENT_ID,
          planUntil,
          files: files ?? [],
          zotero,
        }),
      ),
  );
  const auth = Layer.succeed(TokenVerifier)({
    verify: Effect.fnUntraced(function* (credential) {
      const entry = (yield* accounts).findLast((entry) =>
        Equal.equals(entry.token, credential),
      );
      if (!entry || !isOAuthClientId(entry.clientId))
        return yield* Unauthorized.make({});
      return {
        accountId: entry.account.id,
        clientId: entry.clientId,
        scopes: entry.scopes ?? ["profile", "email"],
      };
    }),
  });

  const directory = Layer.succeed(AccountDirectory)({
    find: Effect.fnUntraced(function* (id) {
      const entry = (yield* accounts).findLast(
        (entry) => entry.account.id === id,
      );
      if (!entry) return undefined;
      const { account, planUntil, files } = entry;
      const now = yield* DateTime.now;
      return {
        account,
        planUntil:
          planUntil && planUntil.getTime() > DateTime.toEpochMillis(now)
            ? planUntil
            : null,
        storage: keepsFiles(planUntil, now)
          ? {
              usedBytes: files.reduce((sum, file) => sum + file.size, 0),
              quotaBytes: options.quotaBytes ?? 25_000_000_000,
            }
          : null,
      };
    }),
  });
  const credentials = Layer.succeed(WebdavCredentials)({
    url: options.webdavUrl ?? "http://127.0.0.1:8896/",
    mint: Effect.fnUntraced(function* ({ accountId }) {
      const entry = (yield* accounts).findLast(
        (entry) => entry.account.id === accountId,
      );
      if (!entry) return "AccountMissing" as const;
      const now = yield* DateTime.now;
      if (!keepsFiles(entry.planUntil, now)) return "PlanRequired" as const;
      return {
        userName: randomText(12),
        secret: Redacted.make(randomText(26)),
        created: DateTime.toDateUtc(now),
      };
    }),
  });
  const files = Layer.succeed(AttachmentFiles)({
    locate: Effect.fnUntraced(function* ({ accountId, key }) {
      const entry = (yield* accounts).findLast(
        (entry) => entry.account.id === accountId,
      );
      const now = yield* Clock.currentTimeMillis;
      if (!entry?.planUntil || entry.planUntil.getTime() <= now)
        return "PlanRequired" as const;
      const file = entry.files.find((file) => file.key === key);
      if (!file) return "NotStored" as const;
      if (file.kind === "zip") return "NotReadable" as const;
      const expires = Math.floor(now / 1000) + FILE_ADDRESS_SECONDS;
      const url = new URL(
        `raw/${accountId}/${key}/${file.md5}`,
        options.filesUrl ?? "https://files.example/",
      );
      url.searchParams.set("expires", String(expires));
      return {
        url: url.href,
        expiresAt: DateTime.toDateUtc(DateTime.makeUnsafe(expires * 1000)),
        size: file.size,
        md5: file.md5,
        name: storedBaseName(file.name, key),
      };
    }),
  });
  const refusedByCheck = new Set<string>();
  const zoteroOf = (accountId: string) =>
    Effect.map(accounts, (entries) => {
      const zotero = entries.findLast(
        (entry) => entry.account.id === accountId,
      )?.zotero;
      return zotero &&
        (zotero.status === "refused" || refusedByCheck.has(accountId))
        ? ("Refused" as const)
        : (zotero ?? ("NotConnected" as const));
    });
  const zoteroConnections = Layer.succeed(ZoteroConnections)({
    read: Effect.fnUntraced(function* (accountId) {
      const zotero = yield* zoteroOf(accountId);
      if (typeof zotero === "string") return zotero;
      return {
        userId: zotero.userId,
        userName: zotero.userName,
        key: Redacted.make(zotero.key),
        access: zotero.access,
      };
    }),
    check: Effect.fnUntraced(function* (accountId) {
      const zotero = yield* zoteroOf(accountId);
      if (typeof zotero === "string") return zotero;
      if (zotero.keyCheck === "silent") return "ZoteroUnavailable" as const;
      if (zotero.keyCheck === "rate-limited")
        return { retryAfterSeconds: options.retryAfterSeconds };
      if (zotero.keyCheck !== "refuses") return "Active" as const;
      refusedByCheck.add(accountId);
      return "Refused" as const;
    }),
  });
  return layerZotlitApi({
    minimumClientVersion: Effect.succeed(options.minimumClientVersion),
    retryAfterSeconds: options.retryAfterSeconds,
    pricingUrl: Effect.succeed(
      lineOrigins(options.line ?? "development").pricingUrl,
    ),
  }).pipe(
    HttpRouter.provideRequest(
      Layer.mergeAll(directory, credentials, files, zoteroConnections),
    ),
    Layer.provide(auth),
  );
};
