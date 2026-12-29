import type { WebdavLogin } from "#kit/credential-store.ts";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import type { HttpClientResponse } from "effect/http";
import {
  FetchHttpClient,
  Headers,
  HttpBody,
  HttpClient,
  HttpClientRequest,
  UrlParams,
} from "effect/http";

import type { TokenAnswer } from "@zotlit/cloud-contract";
import {
  API_PREFIX,
  CLIENT_VERSION_HEADER,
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
import type {
  DeviceCode,
  TokenRequestFailed,
} from "@zotlit/device-grant/oauth-requests.ts";
import { oauthRequests } from "@zotlit/device-grant/oauth-requests.ts";
import { layerCloudHttpClient } from "@zotlit/device-grant/transport.ts";
import { CLOUD_REQUEST_DEADLINE_MS } from "@zotlit/shared/cloud-request";
import { failureFacts } from "@zotlit/shared/log-text";

import type { MintAnswer } from "./device-flow.ts";
import type { StorageAnswer } from "./storage-usage.ts";

const NAME_LIMIT = 100;

const decodeCredential = Schema.decodeUnknownOption(WebdavCredential);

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

const CLOUD_FETCH: RequestInit = {
  redirect: "error",
  credentials: "omit",
  cache: "no-store",
};

const exchangeWith =
  (client: HttpClient.HttpClient) =>
  <A, E>(
    request: HttpClientRequest.HttpClientRequest,
    read: (
      response: HttpClientResponse.HttpClientResponse,
    ) => Effect.Effect<A, E>,
    budgetMs: number,
  ) =>
    Effect.gen(function* () {
      const response = yield* client.execute(request);
      return { status: response.status, body: yield* read(response) };
    }).pipe(
      Effect.timeout(budgetMs),
      Effect.provideService(FetchHttpClient.RequestInit, CLOUD_FETCH),
    );

interface MintRequest {
  readonly accessToken: Redacted.Redacted<string>;
  readonly name: string;
}

const mint = (
  apiOrigin: string,
  clientVersion: string,
  { accessToken, name }: MintRequest,
) =>
  HttpClientRequest.post(`${apiOrigin}${API_PREFIX}/webdav_credentials`).pipe(
    HttpClientRequest.setHeaders({
      authorization: `Bearer ${Redacted.value(accessToken)}`,
      [CLIENT_VERSION_HEADER]: clientVersion,
    }),
    HttpClientRequest.bodyText(JSON.stringify({ name }), "application/json"),
  );

const MINT_UNKNOWN: MintAnswer = { _tag: "Unknown" };
const CODE_EXPIRED: MintAnswer = { _tag: "Refused", reason: "expired" };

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

const quotaQuery = (line: WorkerLine, { username, password }: WebdavLogin) =>
  HttpClientRequest.makeWith(
    "PROPFIND",
    `${storageOrigins[line]}/zotero/`,
    UrlParams.empty,
    Option.none(),
    Headers.empty,
    HttpBody.empty,
  ).pipe(
    HttpClientRequest.setHeaders({
      authorization: `Basic ${btoa(`${username}:${Redacted.value(password)}`)}`,
      depth: "0",
    }),
    HttpClientRequest.bodyText(QUOTA_QUERY, "application/xml; charset=utf-8"),
  );

const grantClient = {
  clientId: ZOTERO_CLIENT_ID,
  scopes: ZOTERO_SCOPES,
  tokens: (answer: TokenAnswer) => Option.some(answer.access_token),
};

export class CompanionCloud extends Context.Service<
  CompanionCloud,
  {
    readonly line: WorkerLine;
    readonly requestDeviceCode: Effect.Effect<DeviceCode, TokenRequestFailed>;
    readonly deviceToken: (
      deviceCode: Redacted.Redacted<string>,
    ) => Effect.Effect<Redacted.Redacted<string>, TokenRequestFailed>;
    /** Sends nothing at or after `expiresAt`, when the device code expires. */
    readonly mintCredential: (
      request: MintRequest,
      expiresAt: number,
    ) => Effect.Effect<MintAnswer>;
    /** Asks the storage Worker of `line`, which can differ from the line of this build. */
    readonly storageUsage: (
      line: WorkerLine,
      login: WebdavLogin,
    ) => Effect.Effect<StorageAnswer>;
  }
>()("zotlit/zotero/CompanionCloud") {}

export const layerCompanionCloud = (line: WorkerLine, clientVersion: string) =>
  Layer.effect(
    CompanionCloud,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const exchange = exchangeWith(http);
      const grantHttp = yield* Layer.build(layerCloudHttpClient);
      const requestsFor = yield* Effect.provide(oauthRequests, grantHttp);
      const origins = lineOrigins(line);
      const { requestDeviceCode, deviceToken } = requestsFor(
        origins,
        grantClient,
      );
      return CompanionCloud.of({
        line,
        requestDeviceCode,
        deviceToken,
        mintCredential: Effect.fnUntraced(
          function* (request, expiresAt) {
            const left = expiresAt - (yield* Clock.currentTimeMillis);
            if (left <= 0) return CODE_EXPIRED;
            const { status, body } = yield* exchange(
              mint(origins.apiOrigin, clientVersion, request),
              (response) =>
                response.json.pipe(
                  Effect.orElseSucceed((): unknown => undefined),
                ),
              Math.min(CLOUD_REQUEST_DEADLINE_MS, left),
            );
            return decodeMint(status, body);
          },
          Effect.orElseSucceed(() => MINT_UNKNOWN),
        ),
        storageUsage: Effect.fnUntraced(
          function* (line, login) {
            const { status, body } = yield* exchange(
              quotaQuery(line, login),
              (response) => response.text,
              CLOUD_REQUEST_DEADLINE_MS,
            );
            const answer = decodeStorageUsage(status, body);
            if (answer._tag === "Failed")
              yield* Effect.logWarning(
                "the storage Worker gave no storage use",
              ).pipe(Effect.annotateLogs({ status }));
            return answer;
          },
          Effect.catch((error) =>
            Effect.logWarning("could not read the storage use").pipe(
              Effect.annotateLogs({ failure: failureFacts(error) }),
              Effect.as<StorageAnswer>({ _tag: "Failed" }),
            ),
          ),
        ),
      });
    }),
  );
