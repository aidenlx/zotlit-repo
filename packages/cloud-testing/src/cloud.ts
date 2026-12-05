import type { Account } from "@zotlit/cloud-contract";

import type { PlanState } from "./api.ts";
import { API_CORS, startApi } from "./api.ts";
import type { NewAccount } from "./auth.ts";
import { ACCOUNT_CORS, startAuth } from "./auth.ts";
import { OBSIDIAN_ORIGINS, withCors } from "./cors.ts";
import { listen } from "./loopback.ts";

const EACH_CLIENT_VERSION = "0.0.0";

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
  const api = startApi({
    issuer: auth.issuer,
    apiAudience: `${apiServer.origin}/`,
    minimumClientVersion,
    keySet: auth.keySet,
    find: (accountId) => accounts.get(accountId),
  });
  accountServer.handle(withCors(allowedOrigins, ACCOUNT_CORS, auth.handler));
  apiServer.handle(withCors(allowedOrigins, API_CORS, api.handler));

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
    stop,
    [Symbol.asyncDispose]: stop,
  };
}
