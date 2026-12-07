import type { Account } from "@zotlit/cloud-contract";

import type { PlanState } from "./api.ts";
import { API_CORS, startApi } from "./api.ts";
import type { NewAccount } from "./auth.ts";
import { ACCOUNT_CORS, AUTH_PATH, startAuth } from "./auth.ts";
import { OBSIDIAN_ORIGINS, withCors } from "./cors.ts";
import { listen } from "./loopback.ts";

const EACH_CLIENT_VERSION = "0.0.0";

export type RefusedRoute = "me" | "token";

export interface Refusal {
  readonly status: 401 | 429 | 503;
  readonly retryAfterSeconds?: number;
}

const REFUSAL_BODIES: Record<
  RefusedRoute,
  Record<Refusal["status"], object>
> = {
  me: {
    401: { _tag: "Unauthorized" },
    429: { code: "TOO_MANY_REQUESTS" },
    503: { _tag: "ServiceUnavailable" },
  },
  token: {
    401: { error: "invalid_client" },
    429: { code: "TOO_MANY_REQUESTS" },
    503: { code: "TEMPORARILY_UNAVAILABLE" },
  },
};

const routeOf = (request: Request): RefusedRoute | undefined => {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === "/me") return "me";
  if (request.method === "POST" && pathname === `${AUTH_PATH}/oauth2/token`)
    return "token";
  return undefined;
};

export interface CloudOptions {
  readonly minimumClientVersion?: string;
  readonly allowedOrigins?: readonly string[];
  readonly codeIntervalSeconds?: number;
  readonly codeLifetimeSeconds?: number;
}

export interface Cloud extends AsyncDisposable {
  readonly accountOrigin: string;
  readonly apiOrigin: string;
  readonly createAccount: (account: NewAccount & PlanState) => Promise<Account>;
  readonly setPlan: (accountId: string, plan: PlanState) => void;
  readonly endRefreshReuse: () => Promise<void>;
  readonly endSignIns: (accountId: string) => Promise<number>;
  readonly refuseNext: (route: RefusedRoute, refusal: Refusal) => void;
  readonly stop: () => Promise<void>;
}

export async function startCloud({
  minimumClientVersion = EACH_CLIENT_VERSION,
  allowedOrigins = OBSIDIAN_ORIGINS,
  codeIntervalSeconds = 5,
  codeLifetimeSeconds = 10 * 60,
}: CloudOptions = {}): Promise<Cloud> {
  const accountServer = await listen();
  const apiServer = await listen();
  const auth = await startAuth(accountServer.origin, `${apiServer.origin}/`, {
    intervalSeconds: codeIntervalSeconds,
    lifetimeSeconds: codeLifetimeSeconds,
  });
  const accounts = new Map<string, { account: Account; plan: PlanState }>();
  const ended = new Map<string, number>();
  const refusals = new Map<RefusedRoute, Refusal[]>();
  const api = startApi({
    issuer: auth.issuer,
    apiAudience: `${apiServer.origin}/`,
    minimumClientVersion,
    keySet: auth.keySet,
    find: (accountId) => accounts.get(accountId),
    endedAt: (accountId) => ended.get(accountId),
  });
  const refusing =
    (handler: (request: Request) => Promise<Response>) =>
    (request: Request): Promise<Response> => {
      const route = routeOf(request);
      const refusal =
        route === undefined ? undefined : refusals.get(route)?.shift();
      if (route === undefined || refusal === undefined) return handler(request);
      const { status, retryAfterSeconds } = refusal;
      return Promise.resolve(
        Response.json(REFUSAL_BODIES[route][status], {
          status,
          headers:
            retryAfterSeconds === undefined
              ? {}
              : { "retry-after": String(retryAfterSeconds) },
        }),
      );
    };
  accountServer.handle(
    withCors(allowedOrigins, ACCOUNT_CORS, refusing(auth.handler)),
  );
  apiServer.handle(withCors(allowedOrigins, API_CORS, refusing(api.handler)));

  const stop = async () => {
    await Promise.all([accountServer.close(), apiServer.close()]);
    await api.dispose();
  };
  return {
    accountOrigin: accountServer.origin,
    apiOrigin: apiServer.origin,
    createAccount: async ({ email, password, name, ...plan }) => {
      const account = await auth.createAccount({
        email,
        password,
        ...(name === undefined ? {} : { name }),
      });
      accounts.set(account.id, { account, plan });
      return account;
    },
    setPlan: (accountId, plan) => {
      const entry = accounts.get(accountId);
      if (!entry) throw new Error(`The stand-in has no account ${accountId}.`);
      accounts.set(accountId, { ...entry, plan });
    },
    endRefreshReuse: auth.endRefreshReuse,
    endSignIns: async (accountId) => {
      const endedAt = await auth.endSignIns(accountId);
      ended.set(accountId, endedAt);
      return endedAt;
    },
    refuseNext: (route, refusal) => {
      refusals.set(route, [...(refusals.get(route) ?? []), refusal]);
    },
    stop,
    [Symbol.asyncDispose]: stop,
  };
}
