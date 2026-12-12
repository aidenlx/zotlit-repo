import { getLogger } from "@logtape/logtape";
import { Option, Redacted, Schema } from "effect";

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

export interface PostInit {
  readonly method: "POST";
  readonly body: string | URLSearchParams;
  readonly headers?: Record<string, string>;
  readonly redirect: "error";
  readonly signal: AbortSignal;
}

export type Fetch = (url: string, init: PostInit) => Promise<Response>;

export interface CloudHttp {
  readonly fetch: Fetch;
  readonly signal: AbortSignal;
}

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
  if (status === 402) return failed("plan-required");
  const credential =
    status === 200 || status === 201
      ? Option.getOrUndefined(decodeCredential(body))
      : undefined;
  if (!credential) return failed("failed");
  return {
    _tag: "Minted",
    login: { username: credential.id, password: credential.password },
  };
}

export function credentialName(text: string): string {
  return text.trim().slice(0, NAME_LIMIT).trim();
}

async function post(
  http: CloudHttp,
  url: string,
  init: { body: string | URLSearchParams; headers?: Record<string, string> },
): Promise<{ status: number; body: unknown }> {
  const response = await http.fetch(url, {
    ...init,
    method: "POST",
    redirect: "error",
    signal: http.signal,
  });
  const body: unknown = await response.json().catch(() => undefined);
  return { status: response.status, body };
}

export async function requestDeviceCode(http: CloudHttp, line: WorkerLine) {
  const { issuer, apiAudience } = lineOrigins(line);
  const { status, body } = await post(http, `${issuer}/device/code`, {
    body: new URLSearchParams({
      client_id: ZOTERO_CLIENT_ID,
      scope: ZOTERO_SCOPES.join(" "),
      resource: apiAudience,
    }),
  });
  return decodeDeviceCode(line, status, body);
}

export async function pollToken(
  http: CloudHttp,
  line: WorkerLine,
  deviceCode: Redacted.Redacted<string>,
): Promise<TokenPoll> {
  const { issuer, apiAudience } = lineOrigins(line);
  const { status, body } = await post(http, `${issuer}/oauth2/token`, {
    body: new URLSearchParams({
      grant_type: DEVICE_CODE_GRANT_TYPE,
      client_id: ZOTERO_CLIENT_ID,
      device_code: Redacted.value(deviceCode),
      resource: apiAudience,
    }),
  });
  return decodeTokenPoll(status, body);
}

export async function mintCredential(
  http: CloudHttp,
  line: WorkerLine,
  request: {
    readonly accessToken: Redacted.Redacted<string>;
    readonly name: string;
    readonly clientVersion: string;
  },
): Promise<MintAnswer> {
  const { apiOrigin } = lineOrigins(line);
  const { status, body } = await post(
    http,
    `${apiOrigin}${API_PREFIX}/webdav_credentials`,
    {
      body: JSON.stringify({ name: request.name }),
      headers: {
        authorization: `Bearer ${Redacted.value(request.accessToken)}`,
        "content-type": "application/json",
        [CLIENT_VERSION_HEADER]: request.clientVersion,
      },
    },
  );
  return decodeMint(status, body);
}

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
  // In the month after a plan ends, the storage Worker refuses each upload and
  // answers no available bytes below the quota.
  const locked =
    usedBytes < quotaBytes && byteCount(body, QUOTA_COUNT.available) === 0;
  return { _tag: locked ? "Locked" : "Open", usedBytes, quotaBytes };
}

export interface StorageHttp {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly signal: AbortSignal;
}

export async function requestStorageUsage(
  http: StorageHttp,
  line: WorkerLine,
  login: WebdavLogin,
): Promise<StorageAnswer> {
  const basic = btoa(`${login.username}:${Redacted.value(login.password)}`);
  const response = await http.fetch(`${storageOrigins[line]}/zotero/`, {
    method: "PROPFIND",
    headers: {
      authorization: `Basic ${basic}`,
      depth: "0",
      "content-type": "application/xml; charset=utf-8",
    },
    body: QUOTA_QUERY,
    credentials: "omit",
    redirect: "error",
    signal: http.signal,
  });
  const answer = decodeStorageUsage(response.status, await response.text());
  if (answer._tag === "Failed") {
    logger.warning("the storage Worker gave no storage use", {
      status: response.status,
    });
  }
  return answer;
}
