import { Redacted, Context, Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";

import {
  Account,
  AttachmentFile,
  Plan,
  WebdavCredential,
  WebdavUserName,
  ZotlitApi,
} from "./api.ts";
import { AccountId } from "./conventions.ts";
import type { ServiceUnavailable } from "./errors.ts";
import {
  FileNotReadable,
  PlanRequired,
  ResourceMissing,
  Unauthorized,
} from "./errors.ts";
import { CurrentAccount } from "./middleware.ts";
import { PRICING_URL } from "./oauth.ts";

interface DirectoryEntry {
  readonly account: {
    readonly id: string;
    readonly name: Redacted.Redacted<string>;
    readonly email: Redacted.Redacted<string>;
  };
  readonly planUntil: Date | null;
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
  readonly created: Date;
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
  readonly expiresAt: Date;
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

const fileRefusals = {
  PlanRequired: () => PlanRequired.make({ pricing_url: PRICING_URL }),
  NotStored: () => ResourceMissing.make({}),
  NotReadable: () => FileNotReadable.make({}),
} satisfies Record<FileRefusal, () => unknown>;

export const accountHandlers = HttpApiBuilder.group(
  ZotlitApi,
  "account",
  (handlers) => {
    const currentAccount = Effect.gen(function* () {
      const { accountId } = yield* CurrentAccount;
      const directory = yield* AccountDirectory;
      const entry = yield* directory.find(accountId);
      if (!entry) return yield* Unauthorized.make({});
      return entry;
    });
    return handlers
      .handle("retrieve", () =>
        Effect.map(currentAccount, ({ account, planUntil }) =>
          Account.make({
            id: AccountId.make(account.id),
            email: Redacted.value(account.email),
            name: Redacted.value(account.name),
            plan_ends_at: planUntil,
          }),
        ),
      )
      .handle("plan", () =>
        Effect.gen(function* () {
          const { planUntil } = yield* currentAccount;
          if (planUntil === null)
            return yield* PlanRequired.make({
              pricing_url: PRICING_URL,
            });
          return Plan.make({ ends_at: planUntil });
        }),
      );
  },
);

export const webdavCredentialHandlers = HttpApiBuilder.group(
  ZotlitApi,
  "webdavCredentials",
  (handlers) =>
    handlers.handle("create", ({ payload: { name } }) =>
      Effect.gen(function* () {
        const { accountId } = yield* CurrentAccount;
        const credentials = yield* WebdavCredentials;
        const minted = yield* credentials.mint({ accountId, name });
        if (minted === "AccountMissing") return yield* Unauthorized.make({});
        if (minted === "PlanRequired")
          return yield* PlanRequired.make({ pricing_url: PRICING_URL });
        return WebdavCredential.make({
          id: WebdavUserName.make(minted.userName),
          name,
          url: credentials.url,
          password: minted.secret,
          created: minted.created,
        });
      }),
    ),
);

export const fileHandlers = HttpApiBuilder.group(
  ZotlitApi,
  "files",
  (handlers) =>
    handlers.handle("retrieve", ({ params: { id } }) =>
      Effect.gen(function* () {
        const { accountId } = yield* CurrentAccount;
        const files = yield* AttachmentFiles;
        const located = yield* files.locate({ accountId, key: id });
        if (typeof located === "string") return yield* fileRefusals[located]();
        return AttachmentFile.make({
          id,
          url: located.url,
          expires_at: located.expiresAt,
          size: located.size,
          md5: located.md5,
          name: located.name,
        });
      }),
    ),
);
