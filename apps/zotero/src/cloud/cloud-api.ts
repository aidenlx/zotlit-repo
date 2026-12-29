import { getLogger } from "@logtape/logtape";
import { Clock, Effect, Option, Redacted, Schema } from "effect";
import type { HttpClientResponse } from "effect/http";
import {
  FetchHttpClient,
  Headers,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  UrlParams,
} from "effect/http";

import {
  API_PREFIX,
  CLIENT_VERSION_HEADER,
  DEVICE_CODE_GRANT_TYPE,
  DeviceCodeAnswer,
  OAuthError,
  TokenAnswer,
  WebdavCredential,
  ZOTERO_CLIENT_ID,
  ZOTERO_SCOPES,
} from "@zotlit/cloud-contract";
import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import {
  lineOrigins,
  storageOrigins,
  ZOTLIT_DAV_NAMESPACE,
} from "@zotlit/cloud-contract/lines";
import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";

import type {
  DeviceCode,
  FailReason,
  MintAnswer,
  TokenPoll,
} from "./device-flow.ts";
import type { WebdavLogin } from "./file-sync.ts";
import { signInPage } from "./sign-in-page.ts";
import type { StorageAnswer } from "./storage-usage.ts";

const logger = getLogger(["zotlit", "zotero", "cloud"]);

const DEFAULT_INTERVAL_S = 5;
const NAME_LIMIT = 100;

const failed = (reason: FailReason) => ({ _tag: "Failed", reason }) as const;

const decodeDeviceCodeAnswer = Schema.decodeUnknownOption(DeviceCodeAnswer);
const decodeTokenAnswer = Schema.decodeUnknownOption(TokenAnswer);
const decodeOAuthError = Schema.decodeUnknownOption(OAuthError);
const decodeCredential = Schema.decodeUnknownOption(WebdavCredential);

export function decodeDeviceCode(
  line: WorkerLine,
  status: number,
  body: unknown,
):
  | { readonly _tag: "Issued"; readonly code: DeviceCode }
  | { readonly _tag: "Failed"; readonly reason: FailReason } {
  const answer =
    status === 200
      ? Option.getOrUndefined(decodeDeviceCodeAnswer(body))
      : undefined;
  if (!answer) return failed("failed");
  const page = signInPage(
    line,
    answer.verification_uri,
    answer.verification_uri_complete,
  );
  if (page === undefined) return failed("failed");
  const interval = answer.interval ?? 0;
  return {
    _tag: "Issued",
    code: {
      deviceCode: answer.device_code,
      userCode: answer.user_code,
      page,
      expiresInMs: answer.expires_in * 1000,
      intervalMs: (interval > 0 ? interval : DEFAULT_INTERVAL_S) * 1000,
    },
  };
}

export function decodeTokenPoll(status: number, body: unknown): TokenPoll {
  if (status === 200) {
    const answer = Option.getOrUndefined(decodeTokenAnswer(body));
    return answer
      ? { _tag: "Approved", accessToken: answer.access_token }
      : failed("failed");
  }
  if (status >= 500) return { _tag: "Unanswered" };
  switch (Option.getOrUndefined(decodeOAuthError(body))?.error) {
    case "authorization_pending":
      return { _tag: "Pending" };
    case "slow_down":
      return { _tag: "SlowDown" };
    case "expired_token":
      return failed("expired");
    case "access_denied":
      return failed("denied");
    default:
      return failed("failed");
  }
}

export function decodeMint(status: number, body: unknown): MintAnswer {
  if (status >= 400 && status < 500 && status !== 408)
    return {
      _tag: "Refused",
      reason: status === 402 ? "plan-required" : "failed",
    };
  if (status !== 200 && status !== 201) return { _tag: "Unknown" };
  const credential = Option.getOrUndefined(decodeCredential(body));
  if (!credential) return { _tag: "Unknown" };
  return {
    _tag: "Minted",
    login: { username: credential.id, password: credential.password },
  };
}

export function credentialName(text: string): string {
  return text.trim().slice(0, NAME_LIMIT).trim();
}

export class CodeExpired extends Schema.TaggedError<
  CodeExpired,
  { readonly brand: unique symbol }
>()("CodeExpired", {}) {}

const CLOUD_FETCH: RequestInit = {
  redirect: "error",
  credentials: "omit",
  cache: "no-store",
};

const exchange = <A, E>(
  request: HttpClientRequest.HttpClientRequest,
  read: (
    response: HttpClientResponse.HttpClientResponse,
  ) => Effect.Effect<A, E>,
  budgetMs: number,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(request);
    return { status: response.status, body: yield* read(response) };
  }).pipe(
    Effect.timeout(budgetMs),
    Effect.provideService(FetchHttpClient.RequestInit, CLOUD_FETCH),
  );

const jsonOrNothing = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(Effect.orElseSucceed((): unknown => undefined));

const signInPost = Effect.fnUntraced(function* (
  request: HttpClientRequest.HttpClientRequest,
  expiresAt: number,
) {
  const budget = Math.min(
    CLOUD_REQUEST_DEADLINE_MS,
    expiresAt - (yield* Clock.currentTimeMillis),
  );
  if (budget <= 0) return yield* CodeExpired.make({});
  return yield* exchange(request, jsonOrNothing, budget);
});

export const requestDeviceCode = Effect.fnUntraced(function* (
  line: WorkerLine,
) {
  const { issuer, apiAudience } = lineOrigins(line);
  const { status, body } = yield* signInPost(
    HttpClientRequest.post(`${issuer}/device/code`).pipe(
      HttpClientRequest.bodyUrlParams({
        client_id: ZOTERO_CLIENT_ID,
        scope: ZOTERO_SCOPES.join(" "),
        resource: apiAudience,
      }),
    ),
    Infinity,
  );
  return decodeDeviceCode(line, status, body);
});

export const pollToken = Effect.fnUntraced(function* (
  line: WorkerLine,
  deviceCode: Redacted.Redacted<string>,
  expiresAt: number,
) {
  const { issuer, apiAudience } = lineOrigins(line);
  const { status, body } = yield* signInPost(
    HttpClientRequest.post(`${issuer}/oauth2/token`).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: DEVICE_CODE_GRANT_TYPE,
        client_id: ZOTERO_CLIENT_ID,
        device_code: Redacted.value(deviceCode),
        resource: apiAudience,
      }),
    ),
    expiresAt,
  );
  return decodeTokenPoll(status, body);
});

const MINT_UNKNOWN: MintAnswer = { _tag: "Unknown" };

export const mintCredential = (
  line: WorkerLine,
  request: {
    readonly accessToken: Redacted.Redacted<string>;
    readonly name: string;
    readonly clientVersion: string;
  },
  expiresAt: number,
): Effect.Effect<MintAnswer, CodeExpired, HttpClient.HttpClient> => {
  const { apiOrigin } = lineOrigins(line);
  return signInPost(
    HttpClientRequest.post(`${apiOrigin}${API_PREFIX}/webdav_credentials`).pipe(
      HttpClientRequest.setHeaders({
        authorization: `Bearer ${Redacted.value(request.accessToken)}`,
        [CLIENT_VERSION_HEADER]: request.clientVersion,
      }),
      HttpClientRequest.bodyText(
        JSON.stringify({ name: request.name }),
        "application/json",
      ),
    ),
    expiresAt,
  ).pipe(
    Effect.map(({ status, body }) => decodeMint(status, body)),
    Effect.catchTags({
      HttpClientError: () => Effect.succeed(MINT_UNKNOWN),
      TimeoutError: () => Effect.succeed(MINT_UNKNOWN),
    }),
  );
};

const QUOTA_QUERY = `<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:" xmlns:Z="${ZOTLIT_DAV_NAMESPACE}"><prop><quota-used-bytes/><quota-available-bytes/><Z:quota-bytes/></prop></propfind>`;

const QUOTA_COUNT = {
  used: /(?<=<(?:[\w.-]+:)?quota-used-bytes(?:\s[^>]*)?>\s*)\d+/u,
  available: /(?<=<(?:[\w.-]+:)?quota-available-bytes(?:\s[^>]*)?>\s*)\d+/u,
  quota: /(?<=<(?:[\w.-]+:)?quota-bytes(?:\s[^>]*)?>\s*)\d+/u,
};

function byteCount(body: string, property: RegExp): number | undefined {
  const count = Number(property.exec(body)?.[0]);
  return Number.isSafeInteger(count) ? count : undefined;
}

export function decodeStorageUsage(
  status: number,
  body: string,
): StorageAnswer {
  if (status === 403) return { _tag: "NoPlan" };
  if (status !== 207) return { _tag: "Failed" };
  const usedBytes = byteCount(body, QUOTA_COUNT.used);
  const quotaBytes = byteCount(body, QUOTA_COUNT.quota);
  if (usedBytes === undefined || quotaBytes === undefined)
    return { _tag: "Failed" };
  const planEnded =
    usedBytes < quotaBytes && byteCount(body, QUOTA_COUNT.available) === 0;
  return { _tag: planEnded ? "Locked" : "Open", usedBytes, quotaBytes };
}

const propfind = (url: string) =>
  HttpClientRequest.makeWith(
    "PROPFIND",
    url,
    UrlParams.empty,
    Option.none(),
    Headers.empty,
    HttpBody.empty,
  );

export const requestStorageUsage = Effect.fnUntraced(function* (
  line: WorkerLine,
  login: WebdavLogin,
) {
  const basic = btoa(`${login.username}:${Redacted.value(login.password)}`);
  const { status, body } = yield* exchange(
    propfind(`${storageOrigins[line]}/zotero/`).pipe(
      HttpClientRequest.setHeaders({
        authorization: `Basic ${basic}`,
        depth: "0",
      }),
      HttpClientRequest.bodyText(QUOTA_QUERY, "application/xml; charset=utf-8"),
    ),
    (response) => response.text,
    CLOUD_REQUEST_DEADLINE_MS,
  );
  const answer = decodeStorageUsage(status, body);
  if (answer._tag === "Failed") {
    logger.warning("the storage Worker gave no storage use", { status });
  }
  return answer;
});
