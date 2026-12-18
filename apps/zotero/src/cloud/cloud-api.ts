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

export interface PostInit {
  readonly method: "POST";
  readonly body: string | URLSearchParams;
  readonly headers?: Record<string, string>;
  readonly redirect: "error";
  readonly signal: AbortSignal;
}

export type Fetch = (url: string, init: PostInit) => Promise<Response>;

export interface CloudHttp {
  readonly newController: () => AbortController;
  readonly now: () => number;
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

type Post = (
  url: string,
  init: Pick<PostInit, "body" | "headers">,
) => Promise<{ status: number; body: unknown }>;

export class CodeExpired extends Error {}

async function withRequestDeadline<A>(
  request: AbortController,
  {
    now,
    expiresAt,
  }: { readonly now: () => number; readonly expiresAt: number },
  send: (check: () => void) => Promise<A>,
): Promise<A> {
  const { signal } = request;
  signal.throwIfAborted();
  const start = now();
  const budget = Math.min(CLOUD_REQUEST_DEADLINE_MS, expiresAt - start);
  if (budget <= 0) throw new CodeExpired();

  const stopped = Promise.withResolvers<never>();
  const stop = () => stopped.reject(new Error("Cloud request stopped"));
  using cleanup = new DisposableStack();
  signal.addEventListener("abort", stop);
  cleanup.defer(() => signal.removeEventListener("abort", stop));
  const timer = setTimeout(() => request.abort(), budget);
  cleanup.defer(() => clearTimeout(timer));

  const check = () => {
    if (now() >= start + budget) request.abort();
    signal.throwIfAborted();
  };
  return await Promise.race([send(check), stopped.promise]);
}

export function signInPost(http: CloudHttp, expiresAt: number): Post {
  return async (url, init) => {
    http.signal.throwIfAborted();
    const request = http.newController();
    const stop = () => request.abort();
    using cleanup = new DisposableStack();
    http.signal.addEventListener("abort", stop);
    cleanup.defer(() => http.signal.removeEventListener("abort", stop));
    return await withRequestDeadline(
      request,
      { now: http.now, expiresAt },
      async (check) => {
        const response = await http.fetch(url, {
          ...init,
          method: "POST",
          redirect: "error",
          signal: request.signal,
        });
        check();
        const body: unknown = await response.json().catch(() => undefined);
        check();
        return { status: response.status, body };
      },
    );
  };
}

export async function requestDeviceCode(post: Post, line: WorkerLine) {
  const { issuer, apiAudience } = lineOrigins(line);
  const { status, body } = await post(`${issuer}/device/code`, {
    body: new URLSearchParams({
      client_id: ZOTERO_CLIENT_ID,
      scope: ZOTERO_SCOPES.join(" "),
      resource: apiAudience,
    }),
  });
  return decodeDeviceCode(line, status, body);
}

export async function pollToken(
  post: Post,
  line: WorkerLine,
  deviceCode: Redacted.Redacted<string>,
): Promise<TokenPoll> {
  const { issuer, apiAudience } = lineOrigins(line);
  const { status, body } = await post(`${issuer}/oauth2/token`, {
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
  post: Post,
  line: WorkerLine,
  request: {
    readonly accessToken: Redacted.Redacted<string>;
    readonly name: string;
    readonly clientVersion: string;
  },
): Promise<MintAnswer> {
  const { apiOrigin } = lineOrigins(line);
  try {
    const { status, body } = await post(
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
  } catch (error) {
    if (error instanceof CodeExpired) throw error;
    return { _tag: "Unknown" };
  }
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
  const planEnded =
    usedBytes < quotaBytes && byteCount(body, QUOTA_COUNT.available) === 0;
  return { _tag: planEnded ? "Locked" : "Open", usedBytes, quotaBytes };
}

export interface StorageHttp {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly aborter: AbortController;
}

export function requestStorageUsage(
  http: StorageHttp,
  line: WorkerLine,
  login: WebdavLogin,
): Promise<StorageAnswer> {
  return withRequestDeadline(
    http.aborter,
    { now: Date.now, expiresAt: Infinity },
    async (check) => {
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
        signal: http.aborter.signal,
      });
      check();
      const body = await response.text();
      check();
      const answer = decodeStorageUsage(response.status, body);
      if (answer._tag === "Failed") {
        logger.warning("the storage Worker gave no storage use", {
          status: response.status,
        });
      }
      return answer;
    },
  );
}
