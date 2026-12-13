import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AccountPage } from "./cloud.ts";
import {
  ACCOUNT_ROW_ID,
  accountRows,
  identityText,
  planText,
  STORAGE_ROW_ID,
} from "./page-model.ts";
import { AccountRead, AccountState, Via, Warning } from "./state.ts";

const PLAN_UNTIL = DateTime.toDateUtc(
  DateTime.makeUnsafe("2099-06-15T12:00:00Z"),
);
const ADA: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: PLAN_UNTIL,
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

const signedIn = (account: AccountRead) => AccountState.SignedIn({ account });

const actionsOf = (state: AccountState) =>
  accountRows(state).flatMap(({ actions }) =>
    (actions ?? []).map(({ kind }) => kind),
  );

describe("the rows of the Account group", () => {
  it("offers the sign-in in the Your account row and says that the browser opens while signed out", () => {
    const rows = accountRows(
      AccountState.SignedOut({ notice: "none", revocationPending: false }),
    );

    expect(rows).toEqual([
      {
        id: ACCOUNT_ROW_ID,
        name: m.settings_account_name(),
        desc: m.settings_account_sign_in_desc(),
        actions: [
          {
            kind: "sign-in",
            label: m.settings_account_sign_in_action(),
            look: "cta",
          },
          {
            kind: "use-code",
            label: m.account_sign_in_use_code_action(),
            look: "plain",
          },
        ],
      },
    ]);
  });

  it("says that ZotLit finishes the sign-out on the server while the revocation of a sign-out waits", () => {
    const state = AccountState.SignedOut({
      notice: "none",
      revocationPending: true,
    });

    expect(accountRows(state)[0]?.status).toBe(
      m.settings_account_sign_out_pending(),
    );
    expect(actionsOf(state)).toEqual(["sign-in", "use-code"]);
  });

  it("gives no pending line once the revocation settled", () => {
    const state = AccountState.SignedOut({
      notice: "none",
      revocationPending: false,
    });

    expect(accountRows(state)[0]?.status).toBeUndefined();
  });

  it.each([
    ["cancelled", m.settings_account_sign_in_cancelled()],
    ["failed", m.settings_account_sign_in_failed()],
    ["codeExpired", m.settings_account_code_expired()],
    ["codeAnswerLost", m.settings_account_code_answer_lost()],
  ] as const)(
    "keeps the sign-in beside the line of a %s sign-in",
    (notice, warning) => {
      const state = AccountState.SignedOut({
        notice,
        revocationPending: false,
      });

      expect(accountRows(state).map((row) => row.warning)).toEqual([warning]);
      expect(actionsOf(state)).toEqual(["sign-in", "use-code"]);
    },
  );

  it("asks to finish the sign-in in the browser with Continue, Cancel and Use a code during a browser sign-in", () => {
    const state = AccountState.SigningIn({
      attempt: { id: "state-1", config: CONFIG, via: Via.Browser() },
    });

    expect(accountRows(state)).toEqual([
      {
        id: ACCOUNT_ROW_ID,
        name: m.settings_account_name(),
        desc: m.settings_account_in_progress_desc(),
        actions: [
          {
            kind: "continue",
            label: m.settings_account_continue_action(),
            look: "cta",
          },
          {
            kind: "cancel",
            label: m.account_sign_in_cancel_action(),
            look: "plain",
          },
          {
            kind: "use-code",
            label: m.account_sign_in_use_code_action(),
            look: "plain",
          },
        ],
      },
    ]);
  });

  it.each([
    ["it gets a code", Via.Getting()],
    ["it shows a code", Via.Shown({ code: CODE })],
  ] as const)(
    "offers Continue and Cancel during a code sign-in while %s",
    (_case, via) => {
      const state = AccountState.SigningIn({
        attempt: { id: "state-1", config: CONFIG, via },
      });

      expect(accountRows(state)[0]?.warning).toBeUndefined();
      expect(actionsOf(state)).toEqual(["continue", "cancel"]);
    },
  );

  it("shows the time to try again after the cloud refused a code", () => {
    const retryAt = DateTime.toEpochMillis(
      DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
    );
    const state = AccountState.SigningIn({
      attempt: {
        id: "state-1",
        config: CONFIG,
        via: Via.Refused({ kind: "limit", retryAt, wait: "running" }),
      },
    });

    expect(accountRows(state)[0]?.warning).toBe(
      m.account_sign_in_code_refused({ time: retryAt }),
    );
    expect(actionsOf(state)).toEqual(["continue", "cancel"]);
  });

  it("shows that the cloud is not available, with its time, after a 503 to the code request", () => {
    const retryAt = DateTime.toEpochMillis(
      DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
    );
    const state = AccountState.SigningIn({
      attempt: {
        id: "state-1",
        config: CONFIG,
        via: Via.Refused({ kind: "unavailable", retryAt, wait: "running" }),
      },
    });

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_unavailable({ time: retryAt }),
    );
  });

  it("shows the signed-in account in one Your account row: who is signed in, the plan below, then Check again as an icon, Manage, and Sign out as a destructive button", () => {
    const rows = accountRows(
      signedIn(AccountRead.Read({ me: ADA, warning: Warning.None() })),
    );

    expect(rows).toEqual([
      {
        id: ACCOUNT_ROW_ID,
        name: m.settings_account_name(),
        desc: identityText(ADA),
        plan: planText(ADA),
        actions: [
          {
            kind: "refresh",
            label: m.settings_account_refresh_action(),
            look: "icon",
            icon: "refresh-cw",
          },
          {
            kind: "manage-account",
            label: m.settings_account_manage_action(),
            look: "plain",
          },
          {
            kind: "sign-out",
            label: m.settings_account_sign_out_action(),
            look: "destructive",
          },
        ],
      },
    ]);
  });

  it("offers the same buttons with and without a plan", () => {
    const actions = (planUntil: CloudAccount["plan_ends_at"]) =>
      actionsOf(
        signedIn(
          AccountRead.Read({
            me: { ...ADA, plan_ends_at: planUntil },
            warning: Warning.None(),
          }),
        ),
      );

    expect(actions(null)).toEqual(actions(PLAN_UNTIL));
  });

  it("says that the account and its storage load, with the sign-out and Manage files as the actions, until the first read ends", () => {
    const state = signedIn(AccountRead.Loading({ last: Option.none() }));

    expect(accountRows(state)).toEqual([
      expect.objectContaining({
        id: ACCOUNT_ROW_ID,
        desc: m.settings_account_loading_desc(),
      }),
      expect.objectContaining({
        id: STORAGE_ROW_ID,
        desc: m.settings_account_storage_loading(),
      }),
    ]);
    expect(actionsOf(state)).toEqual(["sign-out", "open-files"]);
  });

  it("shows only the loading line with the sign-out while Check again reads an account it read before, as before the first read", () => {
    const state = signedIn(AccountRead.Loading({ last: Option.some(ADA) }));

    expect(
      accountRows(state)
        .filter(({ id }) => id === ACCOUNT_ROW_ID)
        .map(({ desc, plan, status, warning, nextStep }) => ({
          desc,
          plan,
          status,
          warning,
          nextStep,
        })),
    ).toEqual([
      {
        desc: m.settings_account_loading_desc(),
        plan: undefined,
        status: undefined,
        warning: undefined,
        nextStep: undefined,
      },
    ]);
    expect(actionsOf(state)).toEqual(["sign-out"]);
  });

  it("shows the failure line with Check again when the account was never read", () => {
    const state = signedIn(AccountRead.Unread({ warning: Warning.Other() }));

    expect(
      accountRows(state).map(({ desc, plan, warning }) => ({
        desc,
        plan,
        warning,
      })),
    ).toEqual([
      {
        desc: m.settings_account_session_desc(),
        plan: undefined,
        warning: m.settings_account_load_failed(),
      },
      {
        desc: "",
        plan: undefined,
        warning: m.settings_account_storage_unread(),
      },
    ]);
    expect(actionsOf(state)).toEqual([
      "refresh",
      "manage-account",
      "sign-out",
      "open-files",
    ]);
  });

  it("keeps the last account beside the failure line when a read failed", () => {
    const state = signedIn(
      AccountRead.Read({ me: ADA, warning: Warning.Other() }),
    );

    expect(accountRows(state)).toEqual([
      expect.objectContaining({
        desc: identityText(ADA),
        plan: planText(ADA),
        warning: m.settings_account_load_failed(),
      }),
    ]);
  });

  it("names the connection only for a read that did not reach the cloud", () => {
    const state = signedIn(
      AccountRead.Read({ me: ADA, warning: Warning.Connection() }),
    );

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_load_failed_connection(),
    );
    expect(m.settings_account_load_failed()).not.toBe(
      m.settings_account_load_failed_connection(),
    );
  });

  const RETRY_AT = DateTime.toEpochMillis(
    DateTime.makeUnsafe("2026-12-07T09:30:00Z"),
  );
  const refreshOf = (state: AccountState) =>
    accountRows(state)
      .flatMap(({ actions }) => actions ?? [])
      .find(({ kind }) => kind === "refresh");

  it.each([
    [
      "too many requests",
      Warning.TooMany({ retryAt: RETRY_AT, wait: "running" }),
      m.settings_account_too_many_requests({ time: RETRY_AT }),
    ],
    [
      "an unavailable cloud",
      Warning.Unavailable({ retryAt: RETRY_AT, wait: "running" }),
      m.settings_account_unavailable({ time: RETRY_AT }),
    ],
  ])(
    "shows the time to try again after %s, with Check again off until then",
    (_, warning, text) => {
      const state = signedIn(AccountRead.Read({ me: ADA, warning }));

      expect(accountRows(state)[0]?.warning).toBe(text);
      expect(text).toContain(
        new Intl.DateTimeFormat("en", { timeStyle: "short" }).format(RETRY_AT),
      );
      expect(refreshOf(state)).toMatchObject({ disabled: true });
      expect(actionsOf(state)).toEqual([
        "refresh",
        "manage-account",
        "sign-out",
      ]);
    },
  );

  it("keeps Check again on, beside Manage account and Sign out, when a start found no connection and sent no refresh", () => {
    const state = signedIn(
      AccountRead.Unread({ warning: Warning.Connection() }),
    );

    const [row] = accountRows(state);
    expect(row).toMatchObject({
      desc: m.settings_account_session_desc(),
      warning: m.settings_account_load_failed_connection(),
    });
    expect(row?.actions?.map(({ kind }) => kind)).toEqual([
      "refresh",
      "manage-account",
      "sign-out",
    ]);
    expect(refreshOf(state)).toMatchObject({
      label: m.settings_account_refresh_action(),
    });
    expect(refreshOf(state)).not.toHaveProperty("disabled");
  });

  const HALF_PAST = DateTime.toEpochMillis(
    DateTime.makeUnsafe("2026-12-07T09:01:30Z"),
  );
  const NEXT_MINUTE = DateTime.toEpochMillis(
    DateTime.makeUnsafe("2026-12-07T09:02:00Z"),
  );
  const ON_THE_MINUTE = DateTime.toEpochMillis(
    DateTime.makeUnsafe("2026-12-07T09:01:00Z"),
  );
  const refusedAt = (kind: "limit" | "unavailable", retryAt: number) =>
    AccountState.SigningIn({
      attempt: {
        id: "state-1",
        config: CONFIG,
        via: Via.Refused({ kind, retryAt, wait: "running" }),
      },
    });

  it.each([
    [
      "too many requests",
      (retryAt: number) =>
        signedIn(
          AccountRead.Read({
            me: ADA,
            warning: Warning.TooMany({ retryAt, wait: "running" }),
          }),
        ),
      m.settings_account_too_many_requests,
    ],
    [
      "an unavailable cloud",
      (retryAt: number) =>
        signedIn(
          AccountRead.Read({
            me: ADA,
            warning: Warning.Unavailable({ retryAt, wait: "running" }),
          }),
        ),
      m.settings_account_unavailable,
    ],
    [
      "a refused code",
      (retryAt: number) => refusedAt("limit", retryAt),
      m.account_sign_in_code_refused,
    ],
    [
      "a code request that the cloud could not answer",
      (retryAt: number) => refusedAt("unavailable", retryAt),
      m.settings_account_unavailable,
    ],
  ])(
    "rounds the time to try again after %s up to the next minute, and keeps a time on the minute",
    (_, stateAt, message) => {
      expect(accountRows(stateAt(HALF_PAST))[0]?.warning).toBe(
        message({ time: NEXT_MINUTE }),
      );
      expect(accountRows(stateAt(ON_THE_MINUTE))[0]?.warning).toBe(
        message({ time: ON_THE_MINUTE }),
      );
    },
  );

  it("turns Check again on when the wait ends, and keeps the time", () => {
    const state = signedIn(
      AccountRead.Unread({
        warning: Warning.TooMany({ retryAt: RETRY_AT, wait: "ended" }),
      }),
    );

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_too_many_requests({ time: RETRY_AT }),
    );
    expect(refreshOf(state)).not.toHaveProperty("disabled");
  });

  it("asks for an update with Check again off when the cloud needs a later version", () => {
    const state = signedIn(
      AccountRead.Unread({ warning: Warning.UpdateRequired() }),
    );

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_update_required(),
    );
    expect(refreshOf(state)).toMatchObject({ disabled: true });
  });

  it("tells a researcher whose sign-in ended to sign in again", () => {
    const state = AccountState.SignedOut({
      notice: "endedByServer",
      revocationPending: false,
    });

    expect(accountRows(state)[0]?.warning).toBe(
      m.settings_account_signed_out_by_server(),
    );
    expect(actionsOf(state)).toEqual(["sign-in"]);
  });
});

describe("the line of who is signed in", () => {
  it("names the account and its e-mail address", () => {
    expect(identityText(ADA)).toBe(
      m.settings_account_signed_in_as({
        name: "Ada",
        email: "ada@example.edu",
      }),
    );
    expect(identityText(ADA)).toBe(
      "You are signed in as Ada (ada@example.edu).",
    );
  });

  it.each(["", "  "])(
    "names only the e-mail address when the name is %j",
    (name) => {
      expect(identityText({ ...ADA, name })).toBe(
        "You are signed in as ada@example.edu.",
      );
    },
  );
});

describe("the plan line", () => {
  it.each([
    ["an account without a plan", null, m.settings_account_plan_none()],
    [
      "an account with an active plan",
      PLAN_UNTIL,
      m.settings_account_plan_until({ date: PLAN_UNTIL.getTime() }),
    ],
  ] as const)("names %s", (_case, planUntil, text) => {
    expect(planText({ ...ADA, plan_ends_at: planUntil })).toBe(text);
  });

  it("writes the last day of the plan in English", () => {
    expect(planText(ADA)).toMatch(/^Plan active until .*2099\.$/);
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
  const used = (bytes: number) => ({ used_bytes: bytes, quota_bytes: QUOTA });

  it("shows no storage row for an api that gives no storage, and does not say no plan", () => {
    const rows = accountRows(read(ADA));

    expect(rows.map(({ id }) => id)).toEqual([ACCOUNT_ROW_ID]);
    expect(JSON.stringify(rows)).not.toContain(
      m.settings_account_storage_no_plan(),
    );
  });

  it("says that file sync comes with a plan, with See plans, for an account with no plan", () => {
    expect(storageRowOf(read(withStorage(null, null)))).toEqual({
      id: STORAGE_ROW_ID,
      name: m.settings_account_storage_name(),
      desc: m.settings_account_storage_no_plan(),
      actions: [
        {
          kind: "see-plans",
          label: m.settings_account_storage_plans_action(),
          look: "plain",
        },
      ],
    });
  });

  it("says how much of the quota is used, in the words and decimal units of the account site, with Manage files", () => {
    expect(storageRowOf(read(withStorage(used(2_400))))).toEqual({
      id: STORAGE_ROW_ID,
      name: m.settings_account_storage_name(),
      desc: m.settings_account_storage_usage({
        used: "2.4 kB",
        limit: "25 GB",
      }),
      actions: [
        {
          kind: "open-files",
          label: m.settings_account_storage_files_action(),
          look: "plain",
        },
      ],
    });
  });

  it.each([
    {
      room: "near the quota",
      bytes: 24_800_000_000,
      status: m.settings_account_storage_near({ left: "200 MB" }),
      warning: undefined,
    },
    {
      room: "at the quota",
      bytes: QUOTA,
      status: undefined,
      warning: m.settings_account_storage_full(),
    },
    {
      room: "over the quota",
      bytes: 25_400_000_000,
      status: undefined,
      warning: m.settings_account_storage_full(),
    },
  ])(
    "marks an account $room as the account site does, and says how to make space",
    ({ bytes, status, warning }) => {
      const row = storageRowOf(read(withStorage(used(bytes))));

      expect([row?.status, row?.warning, row?.nextStep]).toEqual([
        status,
        warning,
        m.settings_account_storage_make_space(),
      ]);
    },
  );

  it("says that the plan ended and Zotero can only download in the month after the plan, and no room note", () => {
    const row = storageRowOf(read(withStorage(used(24_800_000_000), null)));

    expect(row).toEqual(
      expect.objectContaining({
        desc: m.settings_account_storage_usage({
          used: "24.8 GB",
          limit: "25 GB",
        }),
        status: m.settings_account_storage_ended(),
      }),
    );
    expect(row?.warning).toBeUndefined();
  });

  it("keeps the last number while the settings page reads the account again, and after that read failed", () => {
    const me = withStorage(used(2_400));
    const shown = storageRowOf(read(me));

    expect(
      storageRowOf(signedIn(AccountRead.Loading({ last: Option.some(me) }))),
    ).toEqual(shown);
    expect(
      storageRowOf(
        signedIn(AccountRead.Read({ me, warning: Warning.Connection() })),
      ),
    ).toEqual(shown);
  });

  it("shows no storage row while signed out", () => {
    expect(
      storageRowOf(
        AccountState.SignedOut({ notice: "none", revocationPending: false }),
      ),
    ).toBeUndefined();
  });
});
