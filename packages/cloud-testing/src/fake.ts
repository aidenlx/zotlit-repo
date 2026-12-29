import {
  ByteSize,
  Clock,
  Context,
  DateTime,
  Effect,
  Equal,
  Layer,
  Redacted,
  Result,
  Schema,
  SchemaIssue,
  SemVer,
} from "effect";
import { SecureRandom } from "effect/crypto";
import {
  HttpBody,
  HttpEffect,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
  HttpServerRespondable,
} from "effect/http";
import { HttpApiBuilder, HttpApiMiddleware } from "effect/http-api";

import {
  Account,
  AccountId,
  AllowedClients,
  AttachmentFile,
  BearerAuth,
  CLIENT_VERSION_HEADER,
  ClientUpdateRequired,
  ClientVersion,
  CurrentAccount,
  FILE_ADDRESS_SECONDS,
  FileNotReadable,
  InsufficientScope,
  InternalError,
  InvalidRequest,
  Library,
  LibraryBusy,
  LibraryTooLarge,
  MAX_REQUEST_BODY_BYTES,
  NotInLibraryCopy,
  OAUTH_CLIENT_ID,
  PdfText,
  PdfTextCheck,
  PdfTextOff,
  PdfTextRecord,
  PdfTextSearch,
  PdfTextTooLarge,
  PdfTextVersionRefused,
  Plan,
  PlanRequired,
  RateLimited,
  REQUEST_ID_HEADER,
  RouteMissing,
  RequestProblems,
  RequiredScopes,
  ResourceMissing,
  ServiceUnavailable,
  Unauthorized,
  WebdavCredential,
  WebdavUserName,
  ZoteroConnection,
  ZoteroKeyCheck,
  ZoteroKeyRefused,
  ZoteroNotConnected,
  ZoteroUnavailable,
  ZotlitApi,
  storedBaseName,
  isOAuthClientId,
} from "@zotlit/cloud-contract";
import type {
  AttachmentKey,
  PdfTextHit,
  PdfTextHolder,
  ZoteroAccess,
} from "@zotlit/cloud-contract";
import { lineOrigins } from "@zotlit/cloud-contract/lines";
import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { cannotFail } from "@zotlit/shared/cannot-fail";

export interface FakeAccount {
  readonly token: Redacted.Redacted<string>;
  readonly account: {
    readonly id: string;
    readonly email: string;
    readonly name: string;
  };
  readonly planUntil?: DateTime.Utc | null;
  readonly scopes?: readonly string[];
  readonly clientId?: string;
  readonly files?: readonly FakeFile[];
  readonly library?: FakeLibrary;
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

/** The Zotero user library of the connection of a fake account; no value means no connection. */
export interface FakeLibrary {
  readonly userId: number;
  readonly version: number;
  readonly items: number;
  readonly initialCopy?: "ready" | "syncing";
  readonly pdfAttachmentKeys?: readonly string[];
  /** The pages that a search finds. While it is set, the sync of the PDF texts is on. */
  readonly searchPdfTexts?: (search: string) => readonly PdfTextHit[];
}

export const FAKE_ITEM_LIMIT = 100_000;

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
  readonly onWebdavCredential?: (id: string, password: string) => void;
  readonly filesUrl?: string;
  readonly quotaBytes?: number;
  readonly addressNowMillis?: () => number;
}

export const PDF_RECORD_VERSION = 1;
const MAX_PDF_TEXT_PAGES = 1000;

const randomText = (length: number) =>
  Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (byte) => "abcdefghijklmnopqrstuvwxyz234567"[byte % 32],
  ).join("");

export const layerFake = (options: FakeOptions) => {
  const accounts = Effect.isEffect(options.accounts)
    ? options.accounts
    : Effect.succeed(options.accounts);
  const pricing = lineOrigins(options.line ?? "development").pricingUrl;
  const current = Effect.gen(function* () {
    const { accountId } = yield* CurrentAccount;
    const entry = (yield* accounts).findLast(
      (entry) => entry.account.id === accountId,
    );
    if (!entry) return yield* Unauthorized.make({});
    return entry;
  });
  const planned = Effect.gen(function* () {
    const entry = yield* current;
    const now = yield* DateTime.now;
    if (!entry.planUntil || !DateTime.isGreaterThan(entry.planUntil, now))
      return yield* PlanRequired.make({ pricing_url: pricing });
    return { ...entry, planUntil: entry.planUntil };
  });
  const auth = Layer.succeed(BearerAuth)(
    BearerAuth.of({
      bearer: Effect.fnUntraced(function* (next, { credential, endpoint }) {
        const entry = (yield* accounts).findLast((entry) =>
          Equal.equals(entry.token, credential),
        );
        if (!entry) return yield* Unauthorized.make({});
        const clientId = entry.clientId ?? OAUTH_CLIENT_ID;
        if (!isOAuthClientId(clientId)) return yield* Unauthorized.make({});
        const scopes = Context.get(endpoint.annotations, RequiredScopes);
        if (
          scopes.length === 0 ||
          !scopes.every((scope) =>
            (entry.scopes ?? ["profile", "email"]).includes(scope),
          ) ||
          !Context.get(endpoint.annotations, AllowedClients).includes(clientId)
        )
          return yield* InsufficientScope.make({});
        return yield* Effect.provideService(next, CurrentAccount, {
          accountId: entry.account.id,
        });
      }),
    }),
  );
  const version = Layer.succeed(ClientVersion)(
    ClientVersion.of(
      Effect.fnUntraced(function* (next) {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const supplied = request.headers[CLIENT_VERSION_HEADER];
        const parsed = SemVer.parse(supplied ?? "");
        if (
          Result.isFailure(parsed) ||
          SemVer.isLessThan(
            parsed.success,
            SemVer.parseUnsafe(options.minimumClientVersion),
          )
        )
          return yield* ClientUpdateRequired.make({
            minimum_version: options.minimumClientVersion,
          });
        return yield* next;
      }),
    ),
  );
  const account = HttpApiBuilder.group(ZotlitApi, "account", (handlers) =>
    handlers
      .handle("retrieve", () =>
        Effect.gen(function* () {
          const entry = yield* current;
          const now = yield* DateTime.now;
          const plan =
            entry.planUntil && DateTime.isGreaterThan(entry.planUntil, now)
              ? entry.planUntil
              : null;
          const kept =
            entry.planUntil &&
            DateTime.isLessThan(
              now,
              DateTime.add(entry.planUntil, { months: 1 }),
            );
          return Account.make({
            id: AccountId.make(entry.account.id),
            email: entry.account.email,
            name: entry.account.name,
            plan_ends_at: plan && DateTime.toDateUtc(plan),
            storage: kept
              ? {
                  used_bytes: (entry.files ?? []).reduce(
                    (sum, file) => sum + file.size,
                    0,
                  ),
                  quota_bytes: options.quotaBytes ?? 25_000_000_000,
                }
              : null,
          });
        }),
      )
      .handle("plan", () =>
        Effect.map(planned, (entry) =>
          Plan.make({ ends_at: DateTime.toDateUtc(entry.planUntil) }),
        ),
      ),
  );
  const credentials = HttpApiBuilder.group(
    ZotlitApi,
    "webdavCredentials",
    (handlers) =>
      handlers.handle("create", ({ payload: { name } }) =>
        Effect.gen(function* () {
          const entry = yield* current;
          const now = yield* DateTime.now;
          if (
            !entry.planUntil ||
            !DateTime.isLessThan(
              now,
              DateTime.add(entry.planUntil, { months: 1 }),
            )
          )
            return yield* PlanRequired.make({ pricing_url: pricing });
          const id = WebdavUserName.make(randomText(12));
          const password = randomText(26);
          options.onWebdavCredential?.(id, password);
          return WebdavCredential.make({
            id,
            name,
            url: options.webdavUrl ?? "http://127.0.0.1:8896/",
            password: Redacted.make(password),
            created: DateTime.toDateUtc(now),
          });
        }),
      ),
  );
  const locate = Effect.fnUntraced(function* (key: AttachmentKey) {
    const entry = yield* planned;
    const file = entry.files?.find((file) => file.key === key);
    if (!file) return yield* ResourceMissing.make({});
    if (file.kind === "zip") return yield* FileNotReadable.make({});
    const now =
      options.addressNowMillis?.() ?? (yield* Clock.currentTimeMillis);
    const expires = Math.floor(now / 1000) + FILE_ADDRESS_SECONDS;
    const url = new URL(
      `raw/${entry.account.id}/${key}/${file.md5}`,
      options.filesUrl ?? "https://files.example/",
    );
    url.searchParams.set("expires", String(expires));
    return AttachmentFile.make({
      id: key,
      url: url.href,
      expires_at: DateTime.toDateUtc(DateTime.makeUnsafe(expires * 1000)),
      size: file.size,
      md5: file.md5,
      name: storedBaseName(file.name, key),
    });
  });
  const files = HttpApiBuilder.group(ZotlitApi, "files", (handlers) =>
    handlers
      .handle("retrieve", ({ params: { id } }) => locate(id))
      .handle("locate", ({ payload: { file } }) => locate(file)),
  );
  const copies = new Map<string, Library>();
  const empty = Library.make({
    status: "none",
    synced_at: null,
    libraries: [],
    reason: null,
  });
  const copyOf = ({ account, library }: FakeAccount) =>
    Effect.map(DateTime.now, (now) => {
      const ready =
        library &&
        Library.make({
          ...empty,
          status: "ready",
          synced_at: DateTime.toDateUtc(now),
          libraries: [
            { type: "user", id: library.userId, version: library.version },
          ],
        });
      const state =
        copies.get(account.id) ??
        (library?.initialCopy && ready
          ? Library.make({ ...ready, status: library.initialCopy })
          : empty);
      return { state, ready };
    });
  const library = HttpApiBuilder.group(ZotlitApi, "library", (handlers) =>
    handlers
      .handle("retrieve", () =>
        Effect.gen(function* () {
          const entry = yield* planned;
          if (!entry.library)
            return Library.make({ ...empty, status: "not_connected" });
          const { state, ready } = yield* copyOf(entry);
          if (state.status === "syncing" && ready)
            copies.set(entry.account.id, ready);
          return state;
        }),
      )
      .handle("sync", () =>
        Effect.gen(function* () {
          const entry = yield* planned;
          if (!entry.library) return yield* ZoteroNotConnected.make({});
          const { state: before } = yield* copyOf(entry);
          if (before.status === "none" && entry.library.items > FAKE_ITEM_LIMIT)
            return yield* LibraryTooLarge.make({
              item_count: entry.library.items,
              item_limit: FAKE_ITEM_LIMIT,
            });
          const state = Library.make({ ...before, status: "syncing" });
          copies.set(entry.account.id, state);
          return state;
        }),
      ),
  );
  const pdfSyncs = new Map<
    string,
    {
      readonly id: string;
      readonly md5ByHolder: Map<string, string>;
      readonly bytesByMd5: Map<string, number>;
    }
  >();
  const holderOf = ({ library, key }: Pick<PdfTextHolder, "library" | "key">) =>
    `${library.type}/${library.id}/${key}`;
  const startPdfSync = (accountId: string) => {
    if (!pdfSyncs.has(accountId))
      pdfSyncs.set(accountId, {
        id: SecureRandom.uuidV4Unsafe(),
        md5ByHolder: new Map(),
        bytesByMd5: new Map(),
      });
  };
  const pdfTextOf = (accountId: string) => {
    const sync = pdfSyncs.get(accountId);
    if (!sync) return PdfText.make({ status: "off", sync: null });
    const texts = new Set(sync.md5ByHolder.values());
    return PdfText.make({
      status: "on",
      sync: {
        id: sync.id,
        record_version: PDF_RECORD_VERSION,
        texts: texts.size,
        unindexed: 0,
        bytes: [...texts].reduce(
          (sum, md5) => sum + (sync.bytesByMd5.get(md5) ?? 0),
          0,
        ),
      },
    });
  };
  const pdfCopy = Effect.gen(function* () {
    const entry = yield* planned;
    const { account, library } = entry;
    if (!library) return yield* ZoteroNotConnected.make({});
    const { state, ready } = yield* copyOf(entry);
    if (state.status === "none") return yield* NotInLibraryCopy.make({});
    const inCopy = new Set(
      state.synced_at &&
        library.pdfAttachmentKeys?.map(
          (key) => `user/${library.userId}/${key}`,
        ),
    );
    return { accountId: account.id, state, ready, inCopy };
  });
  const pdfSync = Effect.fnUntraced(function* (call: {
    readonly sync_id: string;
    readonly record_version: number;
  }) {
    const { accountId, state, ready, inCopy } = yield* pdfCopy;
    const sync = pdfSyncs.get(accountId);
    if (sync?.id !== call.sync_id) return yield* PdfTextOff.make({});
    if (call.record_version !== PDF_RECORD_VERSION)
      return yield* PdfTextVersionRefused.make({});
    if (state.status === "syncing") {
      if (ready) copies.set(accountId, ready);
      return yield* LibraryBusy.make({});
    }
    return { sync, inCopy };
  });
  const pdfText = HttpApiBuilder.group(ZotlitApi, "pdfText", (handlers) =>
    handlers
      .handle("retrieve", () =>
        Effect.map(current, ({ account, library }) => {
          if (library?.searchPdfTexts) startPdfSync(account.id);
          return pdfTextOf(account.id);
        }),
      )
      .handle("start", () =>
        Effect.map(pdfCopy, ({ accountId }) => {
          startPdfSync(accountId);
          return pdfTextOf(accountId);
        }),
      )
      .handle("remove", () =>
        Effect.map(current, ({ account }) => {
          pdfSyncs.delete(account.id);
          return pdfTextOf(account.id);
        }),
      )
      .handle("check", ({ payload: { holders, ...call } }) =>
        Effect.map(pdfSync(call), ({ sync, inCopy }) => {
          const unheld = holders.filter(
            (holder) => sync.md5ByHolder.get(holderOf(holder)) !== holder.md5,
          );
          return PdfTextCheck.make({
            missing: unheld.filter((holder) => inCopy.has(holderOf(holder))),
            not_in_copy: unheld.filter(
              (holder) => !inCopy.has(holderOf(holder)),
            ),
          });
        }),
      )
      .handle(
        "upload",
        ({ payload: { md5, page_count, attachments, parts, ...call } }) =>
          Effect.gen(function* () {
            const { sync, inCopy } = yield* pdfSync(call);
            if (page_count > MAX_PDF_TEXT_PAGES)
              return yield* PdfTextTooLarge.make({});
            const kept = attachments
              .map(holderOf)
              .filter((holder) => inCopy.has(holder));
            if (kept.length === 0) return yield* NotInLibraryCopy.make({});
            for (const holder of kept) sync.md5ByHolder.set(holder, md5);
            if (!sync.bytesByMd5.has(md5))
              sync.bytesByMd5.set(
                md5,
                parts.reduce((sum, part) => sum + part.length, 0),
              );
            return PdfTextRecord.make({ id: md5 });
          }),
      )
      .handle("search", ({ payload: { search } }) =>
        Effect.gen(function* () {
          const { accountId, state } = yield* pdfCopy;
          const { library } = yield* current;
          if (!pdfSyncs.has(accountId)) return yield* PdfTextOff.make({});
          if (!state.synced_at) return yield* NotInLibraryCopy.make({});
          return PdfTextSearch.make({
            status: "ready",
            progress: null,
            hits: library?.searchPdfTexts?.(search) ?? [],
            cut: false,
          });
        }),
      ),
  );
  const refused = new Set<string>();
  const connection = Effect.gen(function* () {
    const entry = yield* current;
    if (!entry.zotero) return yield* ZoteroNotConnected.make({});
    return { entry, zotero: entry.zotero };
  });
  const zotero = HttpApiBuilder.group(
    ZotlitApi,
    "zoteroConnection",
    (handlers) =>
      handlers
        .handle("retrieve", () =>
          Effect.gen(function* () {
            const { entry, zotero } = yield* connection;
            if (zotero.status === "refused" || refused.has(entry.account.id))
              return yield* ZoteroKeyRefused.make({});
            return ZoteroConnection.make({
              user_id: zotero.userId,
              user_name: zotero.userName,
              key: Redacted.make(zotero.key),
              access: zotero.access,
              status: "active",
            });
          }),
        )
        .handle("check", () =>
          Effect.gen(function* () {
            const { entry, zotero } = yield* connection;
            if (zotero.status === "refused" || refused.has(entry.account.id))
              return ZoteroKeyCheck.make({ status: "refused" });
            if (zotero.keyCheck === "silent")
              return yield* ZoteroUnavailable.make({});
            if (zotero.keyCheck === "rate-limited")
              return yield* RateLimited.make({});
            if (zotero.keyCheck === "refuses") refused.add(entry.account.id);
            return ZoteroKeyCheck.make({
              status: refused.has(entry.account.id) ? "refused" : "active",
            });
          }),
        ),
  );
  const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();
  const problems = HttpApiMiddleware.layerSchemaErrorTransform(
    RequestProblems,
    (error) =>
      Effect.fail(
        InvalidRequest.make({
          errors: formatIssues(error.cause.issue).issues.map((issue) => ({
            path: [
              error.kind.toLowerCase(),
              ...(issue.path ?? []).map((segment) => {
                const key = typeof segment === "object" ? segment.key : segment;
                return typeof key === "number" ? key : String(key);
              }),
            ],
            message: issue.message,
          })),
        }),
      ),
  );
  const fallback = new Map<number, () => HttpServerRespondable.Respondable>([
    [400, () => InvalidRequest.make({})],
    [404, () => RouteMissing.make({})],
    [413, () => PdfTextTooLarge.make({})],
    [500, () => InternalError.make({})],
    [503, () => ServiceUnavailable.make({})],
  ]);
  const conventions = HttpRouter.middleware(
    Effect.succeed((app) =>
      Effect.gen(function* () {
        const id = `req_${SecureRandom.uuidV4Unsafe().replaceAll("-", "")}`;
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.gen(function* () {
            let prepared = response;
            const replacement = fallback.get(response.status);
            if (
              replacement &&
              !(
                "contentType" in response.body &&
                response.body.contentType?.startsWith(
                  "application/problem+json",
                )
              )
            )
              prepared = yield* HttpServerRespondable.toResponse(replacement());
            let result = HttpServerResponse.setHeaders(prepared, {
              [REQUEST_ID_HEADER]: id,
              "cache-control": "no-store",
            });
            if ([429, 503].includes(result.status))
              result = HttpServerResponse.setHeader(
                result,
                "retry-after",
                String(options.retryAfterSeconds),
              );
            if (
              result.body._tag === "Uint8Array" &&
              result.body.contentType?.startsWith("application/problem+json")
            ) {
              const problem = yield* Schema.decodeEffect(
                Schema.fromJsonString(Schema.Unknown),
              )(new TextDecoder().decode(result.body.body)).pipe(
                cannotFail("HttpApiBuilder encoded this response body as JSON"),
              );
              if (typeof problem === "object" && problem !== null)
                result = HttpServerResponse.setBody(
                  result,
                  HttpBody.jsonUnsafe(
                    { ...problem, request_id: id },
                    "application/problem+json",
                  ),
                );
            }
            return result;
          }),
        );
        return yield* Effect.provideService(
          app,
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(MAX_REQUEST_BODY_BYTES),
        );
      }),
    ),
    { global: true },
  );
  return Layer.mergeAll(
    HttpApiBuilder.layer(ZotlitApi).pipe(
      Layer.provide(
        Layer.mergeAll(
          account,
          credentials,
          files,
          library,
          pdfText,
          zotero,
        ).pipe(Layer.provideMerge(Layer.mergeAll(auth, version, problems))),
      ),
    ),
    conventions,
  );
};
