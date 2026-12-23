import { DateTime, Option } from "effect";
import { describe, expect, it } from "vitest";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";

import { planState } from "./plan.ts";

import { AccountRead, AccountState, Warning } from "#core/state.ts";

const NOW = DateTime.toEpochMillis(DateTime.makeUnsafe("2099-06-01T00:00:00Z"));
const me = (planEndsAt: string | null): CloudAccount => ({
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at:
    planEndsAt === null
      ? null
      : DateTime.toDateUtc(DateTime.makeUnsafe(planEndsAt)),
  storage: null,
});
const read = (planEndsAt: string | null) =>
  AccountState.SignedIn({
    account: AccountRead.Read({ me: me(planEndsAt), warning: Warning.None() }),
  });

describe("the plan that features read", () => {
  it("is signed out while no session is held", () => {
    expect(
      planState(
        AccountState.SignedOut({ notice: "none", revocationPending: false }),
        NOW,
      ),
    ).toBe("signed-out");
  });

  it("is unknown while the account was never read", () => {
    expect(
      planState(
        AccountState.SignedIn({
          account: AccountRead.Unread({ warning: Warning.Connection() }),
        }),
        NOW,
      ),
    ).toBe("unknown");
  });

  it("is active until the end of the paid period that the last read gave, also while a new read loads", () => {
    expect(planState(read("2099-06-15T00:00:00Z"), NOW)).toBe("active");
    expect(
      planState(
        AccountState.SignedIn({
          account: AccountRead.Loading({
            last: Option.some(me("2099-06-15T00:00:00Z")),
          }),
        }),
        NOW,
      ),
    ).toBe("active");
  });

  it("is none for an account with no plan and once the paid period ended", () => {
    expect(planState(read(null), NOW)).toBe("none");
    expect(planState(read("2099-05-31T23:59:59Z"), NOW)).toBe("none");
    expect(planState(read("2099-06-01T00:00:00Z"), NOW)).toBe("none");
  });
});
