import type { SessionEnd } from "#core/session-record.ts";
import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import type { AccountPage } from "@zotlit/device-grant/cloud.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { accountRows, STORAGE_ROW_ID } from "./page-model.ts";

import { AccountRead, AccountState, Via, Warning } from "#core/state.ts";

const PLAN_UNTIL = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
);
const ADA: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: PLAN_UNTIL,
  storage: { used_bytes: 2_400, quota_bytes: 25_000_000_000 },
};
const CONFIG = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};
const CODE = {
  userCode: "WDJBMJHT",
  verificationUri: "https://account.test/device" as AccountPage,
  verificationUriComplete:
    "https://account.test/device?user_code=WDJBMJHT" as AccountPage,
};
const RETRY_AT = DateTime.toEpochMillis(
  DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
);

const signedIn = (account: AccountRead) => AccountState.SignedIn({ account });
const attempt = (via: Via) =>
  AccountState.SigningIn({ attempt: { id: "state-1", config: CONFIG, via } });

const actionsOf = (state: AccountState) =>
  accountRows(state).flatMap(({ actions }) =>
    (actions ?? []).map((action) =>
      "disabled" in action && action.disabled === true
        ? `${action.kind}:off`
        : action.kind,
    ),
  );

describe("the account row of a vault that the cloud signed out", () => {
  it.each<[SessionEnd, string]>([
    ["endedByReuse", m.settings_account_ended_by_reuse()],
    ["endedBySignOut", m.settings_account_ended_by_sign_out()],
    ["endedByPassword", m.settings_account_ended_by_password()],
    ["endedByServer", m.settings_account_signed_out_by_server()],
  ])("tells the reason %s", (notice, text) => {
    const [row] = accountRows(
      AccountState.SignedOut({ notice, revocationPending: false }),
    );
    expect(row?.warning).toBe(text);
  });
});

describe("the actions of the Account group", () => {
  it.each<[string, AccountState, readonly string[]]>([
    [
      "a signed-out vault",
      AccountState.SignedOut({ notice: "none", revocationPending: false }),
      ["sign-in", "use-code"],
    ],
    [
      "a vault that the cloud signed out",
      AccountState.SignedOut({
        notice: "endedByServer",
        revocationPending: false,
      }),
      ["sign-in", "manage-account"],
    ],
    [
      "a browser sign-in",
      attempt(Via.Browser()),
      ["continue", "cancel", "use-code"],
    ],
    [
      "a code sign-in",
      attempt(Via.Shown({ code: CODE })),
      ["continue", "cancel"],
    ],
    [
      "the first read of the account",
      signedIn(AccountRead.Loading({ last: Option.none() })),
      ["sign-out", "open-files"],
    ],
    [
      "a new read of an account that was read before",
      signedIn(AccountRead.Loading({ last: Option.some(ADA) })),
      ["sign-out", "open-files"],
    ],
    [
      "an account that was never read",
      signedIn(AccountRead.Unread({ warning: Warning.Connection() })),
      ["refresh", "manage-account", "sign-out", "open-files"],
    ],
    [
      "a read refused until a time",
      signedIn(
        AccountRead.Read({
          me: ADA,
          warning: Warning.TooMany({ retryAt: RETRY_AT, wait: "running" }),
        }),
      ),
      ["refresh:off", "manage-account", "sign-out", "open-files"],
    ],
    [
      "a read refused until a time that passed",
      signedIn(
        AccountRead.Unread({
          warning: Warning.Unavailable({ retryAt: RETRY_AT, wait: "ended" }),
        }),
      ),
      ["refresh", "manage-account", "sign-out", "open-files"],
    ],
    [
      "a cloud that needs a later version",
      signedIn(AccountRead.Unread({ warning: Warning.UpdateRequired() })),
      ["refresh:off", "manage-account", "sign-out", "open-files"],
    ],
  ])("are those of %s", (_case, state, actions) => {
    expect(actionsOf(state)).toEqual(actions);
  });
});

describe("the storage row of the Account group", () => {
  const QUOTA = 25_000_000_000;
  const withStorage = (
    storage: CloudAccount["storage"],
    planEndsAt: CloudAccount["plan_ends_at"] = PLAN_UNTIL,
  ): CloudAccount => ({ ...ADA, plan_ends_at: planEndsAt, storage });
  const storageRowOf = (state: AccountState) =>
    accountRows(state).find(({ id }) => id === STORAGE_ROW_ID);
  const read = (me: CloudAccount) =>
    signedIn(AccountRead.Read({ me, warning: Warning.None() }));

  it("is not there while signed out", () => {
    expect(
      storageRowOf(
        AccountState.SignedOut({ notice: "none", revocationPending: false }),
      ),
    ).toBeUndefined();
  });

  it("offers See plans for an account with no plan, and Manage files for an account with storage", () => {
    expect(actionsOf(read(withStorage(null, null)))).toEqual([
      "refresh",
      "manage-account",
      "sign-out",
      "see-plans",
    ]);
    expect(
      actionsOf(read(withStorage({ used_bytes: 2_400, quota_bytes: QUOTA }))),
    ).toEqual(["refresh", "manage-account", "sign-out", "open-files"]);
  });

  it("keeps the last numbers while the settings page reads the account again, and after that read failed", () => {
    const me = withStorage({ used_bytes: 2_400, quota_bytes: QUOTA });
    const shown = storageRowOf(read(me));

    expect(shown).toBeDefined();
    expect(
      storageRowOf(signedIn(AccountRead.Loading({ last: Option.some(me) }))),
    ).toEqual(shown);
    expect(
      storageRowOf(
        signedIn(AccountRead.Read({ me, warning: Warning.Connection() })),
      ),
    ).toEqual(shown);
  });
});
