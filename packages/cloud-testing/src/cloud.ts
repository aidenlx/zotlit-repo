import { DateTime } from "effect";
import { createHash } from "node:crypto";

import type { SignInEnd } from "@zotlit/cloud-contract";
import { lineOrigins, storageOrigins } from "@zotlit/cloud-contract/lines";
import type {
  FakeFile,
  FakeLibrary,
  FakeZoteroConnection,
} from "@zotlit/cloud-testing/fake";

import type {
  AccountRefusal,
  PlanState,
  StandInAccount as Account,
} from "./api.ts";
import { API_CORS, startApi } from "./api.ts";
import type { NewAccount } from "./auth.ts";
import { ACCOUNT_CORS, AUTH_PATH, startAuth } from "./auth.ts";
import { OBSIDIAN_ORIGINS, withCors } from "./cors.ts";
import type { FileReadRefusal } from "./files.ts";
import { FILES_CORS, filesHandler } from "./files.ts";
import { listen } from "./loopback.ts";
import { emptyStorageHandler } from "./storage.ts";

const EACH_CLIENT_VERSION = "0.0.0";

export interface TokenRefusal {
  readonly status: 401 | 429 | 503;
  readonly retryAfterSeconds?: number;
}

export interface Refusals {
  readonly account: AccountRefusal;
  readonly token: TokenRefusal;
  readonly file: FileReadRefusal;
}

export interface NewFile {
  readonly key: string;
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly kind?: FakeFile["kind"];
  readonly reportedSize?: number;
}

interface StoredFile extends FakeFile {
  readonly bytes: Uint8Array;
}

export type RefusedRoute = keyof Refusals;

export type TokenStep = "request" | "answer";

export type Refusal<Route extends RefusedRoute = RefusedRoute> =
  Refusals[Route];

const TOKEN_REFUSAL_BODIES: Record<TokenRefusal["status"], unknown> = {
  401: { error: "invalid_client" },
  429: { code: "TOO_MANY_REQUESTS" },
  503: { code: "TEMPORARILY_UNAVAILABLE" },
};

const isTokenRequest = (request: Request) =>
  request.method === "POST" &&
  new URL(request.url).pathname === `${AUTH_PATH}/oauth2/token`;

export interface CloudOptions {
  readonly minimumClientVersion?: string;
  readonly allowedOrigins?: readonly string[];
  readonly codeIntervalSeconds?: number;
  readonly codeLifetimeSeconds?: number;
  readonly atDevelopmentOrigins?: boolean;
}

export interface Cloud extends AsyncDisposable {
  readonly accountOrigin: string;
  readonly apiOrigin: string;
  readonly filesOrigin: string;
  readonly createAccount: (account: NewAccount & PlanState) => Promise<Account>;
  readonly setPlan: (accountId: string, plan: PlanState) => void;
  readonly startExportMonth: (accountId: string) => void;
  readonly setZotero: (
    accountId: string,
    zotero: FakeZoteroConnection | undefined,
  ) => void;
  readonly setLibrary: (
    accountId: string,
    library: FakeLibrary | undefined,
  ) => void;
  readonly putFile: (accountId: string, file: NewFile) => FakeFile;
  readonly removeFile: (accountId: string, key: string) => void;
  readonly ageFileAddresses: (seconds: number) => void;
  /** Method and path of each api request, without preflights. */
  readonly apiRequests: () => readonly string[];
  readonly endRefreshReuse: () => Promise<void>;
  readonly expireRotatedRefresh: () => Promise<void>;
  readonly endSignIns: (accountId: string, end?: SignInEnd) => Promise<number>;
  readonly refuseNext: <Route extends RefusedRoute>(
    route: Route,
    refusal: Refusals[Route],
  ) => void;
  readonly closeAccountHostAt: (step: TokenStep) => void;
  readonly holdAccountReads: () => { readonly release: () => void };
  readonly closeAccountHost: () => Promise<void>;
  readonly openAccountHost: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export async function startCloud({
  minimumClientVersion = EACH_CLIENT_VERSION,
  allowedOrigins = OBSIDIAN_ORIGINS,
  codeIntervalSeconds = 5,
  codeLifetimeSeconds = 10 * 60,
  atDevelopmentOrigins = false,
}: CloudOptions = {}): Promise<Cloud> {
  const fixed = atDevelopmentOrigins
    ? { ...lineOrigins("development"), storage: storageOrigins.development }
    : undefined;
  const accountServer = await listen(fixed?.accountOrigin);
  const apiServer = await listen(fixed?.apiOrigin);
  const filesServer = await listen();
  const storageServer = await listen(fixed?.storage);
  const auth = await startAuth(accountServer.origin, `${apiServer.origin}/`, {
    intervalSeconds: codeIntervalSeconds,
    lifetimeSeconds: codeLifetimeSeconds,
  });
  const accounts = new Map<
    string,
    {
      account: Account;
      plan: PlanState;
      files: StoredFile[];
      library?: FakeLibrary | undefined;
      zotero?: FakeZoteroConnection | undefined;
    }
  >();
  const refusals: { [Route in RefusedRoute]: Refusals[Route][] } = {
    account: [],
    token: [],
    file: [],
  };
  const hostCloses: TokenStep[] = [];
  let accountReads: Promise<void> | undefined;
  let passedSeconds = 0;
  const addressNowMillis = () =>
    Temporal.Now.instant().epochMilliseconds + passedSeconds * 1000;
  const entryOf = (accountId: string) => {
    const entry = accounts.get(accountId);
    if (!entry) throw new Error(`The stand-in has no account ${accountId}.`);
    return entry;
  };
  const webdavLogins = new Map<string, string>();
  storageServer.handle(
    emptyStorageHandler((username) => webdavLogins.get(username)),
  );
  const api = startApi({
    issuer: auth.issuer,
    apiAudience: `${apiServer.origin}/`,
    minimumClientVersion,
    filesUrl: `${filesServer.origin}/`,
    keySet: auth.keySet,
    find: (accountId) => accounts.get(accountId),
    endedAt: auth.endedAt,
    familyEndedAt: auth.familyEndedAt,
    takeRefusal: () => refusals.account.shift(),
    accountReadGate: () => accountReads ?? Promise.resolve(),
    addressNowMillis,
    webdav: {
      webdavUrl: `${storageServer.origin}/`,
      onWebdavCredential: (username, password) => {
        webdavLogins.set(username, password);
      },
    },
  });
  const refusingTokens = async (request: Request): Promise<Response> => {
    const closing = isTokenRequest(request) ? hostCloses.shift() : undefined;
    if (closing !== undefined) {
      const answer =
        closing === "answer" ? await auth.handler(request) : new Response();
      await accountServer.close();
      return answer;
    }
    const refusal = isTokenRequest(request)
      ? refusals.token.shift()
      : undefined;
    if (refusal === undefined) return auth.handler(request);
    const { status, retryAfterSeconds } = refusal;
    return Promise.resolve(
      Response.json(TOKEN_REFUSAL_BODIES[status], {
        status,
        headers:
          retryAfterSeconds === undefined
            ? {}
            : { "retry-after": String(retryAfterSeconds) },
      }),
    );
  };
  accountServer.handle(withCors(allowedOrigins, ACCOUNT_CORS, refusingTokens));
  const apiRequests: string[] = [];
  apiServer.handle(
    withCors(allowedOrigins, API_CORS, (request) => {
      apiRequests.push(`${request.method} ${new URL(request.url).pathname}`);
      return api.handler(request);
    }),
  );
  filesServer.handle(
    withCors(
      allowedOrigins,
      FILES_CORS,
      filesHandler({
        bytesOf: (accountId, key, md5) =>
          accounts
            .get(accountId)
            ?.files.find((file) => file.key === key && file.md5 === md5)?.bytes,
        takeRefusal: () => refusals.file.shift(),
        addressNowMillis,
      }),
    ),
  );

  const stop = async () => {
    await Promise.all([
      accountServer.close(),
      apiServer.close(),
      filesServer.close(),
      storageServer.close(),
    ]);
    await api.dispose();
  };
  return {
    accountOrigin: accountServer.origin,
    apiOrigin: apiServer.origin,
    filesOrigin: filesServer.origin,
    createAccount: async ({ email, password, name, ...plan }) => {
      const account = await auth.createAccount({
        email,
        password,
        ...(name === undefined ? {} : { name }),
      });
      accounts.set(account.id, { account, plan, files: [] });
      return account;
    },
    setPlan: (accountId, plan) => {
      entryOf(accountId).plan = plan;
    },
    startExportMonth: (accountId) => {
      entryOf(accountId).plan = { planUntil: DateTime.nowUnsafe() };
    },
    setZotero: (accountId, zotero) => {
      entryOf(accountId).zotero = zotero;
    },
    setLibrary: (accountId, library) => {
      entryOf(accountId).library = library;
    },
    putFile: (accountId, { key, name, bytes, kind = "raw", reportedSize }) => {
      const entry = entryOf(accountId);
      const file = {
        key,
        name,
        kind,
        md5: createHash("md5").update(bytes).digest("hex"),
        size: reportedSize ?? bytes.byteLength,
      };
      entry.files = [
        ...entry.files.filter((stored) => stored.key !== key),
        { ...file, bytes },
      ];
      return file;
    },
    removeFile: (accountId, key) => {
      const entry = entryOf(accountId);
      entry.files = entry.files.filter((stored) => stored.key !== key);
    },
    ageFileAddresses: (seconds) => {
      passedSeconds += seconds;
    },
    apiRequests: () => [...apiRequests],
    endRefreshReuse: auth.endRefreshReuse,
    expireRotatedRefresh: auth.expireRotatedRefresh,
    endSignIns: auth.endSignIns,
    refuseNext: (route, refusal) => {
      refusals[route].push(refusal);
    },
    closeAccountHostAt: (step) => {
      hostCloses.push(step);
    },
    holdAccountReads: () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      accountReads = promise;
      return {
        release: () => {
          accountReads = undefined;
          resolve();
        },
      };
    },
    closeAccountHost: accountServer.close,
    openAccountHost: accountServer.reopen,
    stop,
    [Symbol.asyncDispose]: stop,
  };
}
