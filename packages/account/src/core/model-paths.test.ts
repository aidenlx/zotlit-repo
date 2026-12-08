import type { Scripted } from "#__fixtures__/scripted-cloud.ts";
import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Stream,
} from "effect";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import { AccountId } from "@zotlit/cloud-contract";
import type { Account as CloudAccount } from "@zotlit/cloud-contract";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { Account, layerAccount } from "./account.ts";
import { accountRows } from "./page-model.ts";
import { Online } from "./ports.ts";
import {
  attemptEndNotice,
  callbackNotice,
  startEndNotice,
} from "./sign-in-model.ts";
import type { AccountState, CallbackParams } from "./state.ts";

import {
  memoryPendingStore,
  memoryRevocationStore,
  memoryTokenStore,
  recordingBrowser,
} from "#__fixtures__/ports.ts";
import {
  answers,
  SCRIPTED_CLOUD,
  scriptedCloud,
} from "#__fixtures__/scripted-cloud.ts";

const ME: CloudAccount = {
  object: "account",
  id: AccountId.make("account-1"),
  email: "ada@example.edu",
  name: "Ada",
  plan_ends_at: null,
};
const granted = answers.json(200, {
  access_token: "AccessMarker",
  refresh_token: "RefreshMarker",
  token_type: "Bearer",
  expires_in: 900,
});
const OTHER_ISSUER = "https://later-account.test/api/auth";

interface Step {
  readonly action: string;
  readonly values: Readonly<Record<string, string>>;
}

const vaultOn = (
  vaultId: string,
  pending: ReturnType<typeof memoryPendingStore>,
  { token = memoryTokenStore(), revoking = memoryRevocationStore() } = {},
) =>
  Effect.gen(function* () {
    const cloud = scriptedCloud();
    cloud.script.token = granted;
    cloud.script.me = answers.json(200, ME);
    cloud.script.revoke = answers.json(200, {});
    const browser = recordingBrowser();
    const context = yield* Layer.build(
      layerAccount({
        vaultId,
        clientVersion: "2.3.0",
        config: Effect.succeed(SCRIPTED_CLOUD),
      }).pipe(
        Layer.provide([
          token.layer,
          revoking.layer,
          pending.layer,
          browser.layer,
          Layer.succeed(HttpClient.HttpClient, cloud.client),
          Layer.succeed(Online, Effect.succeed(true)),
        ]),
      ),
    );
    return {
      cloud,
      browser,
      token,
      revoking,
      service: Context.get(context, Account),
    };
  });
type Vault = Effect.Success<ReturnType<typeof vaultOn>>;

const attemptOf = (vault: Vault) =>
  new URL(vault.browser.opened.at(-1) ?? "about:blank").searchParams.get(
    "state",
  ) ?? undefined;

const until = (vault: Vault, done: (state: AccountState) => boolean) =>
  vault.service.changes.pipe(
    Stream.filter((state) => done(state)),
    Stream.runHead,
    Effect.map((state) => Option.getOrThrow(state)),
  );

const AUTHORIZE_ROWS: Readonly<Record<string, AccountState["_tag"]>> = {
  out: "SignedOut",
  signingIn: "SigningIn",
  in: "SignedIn",
};

const AUTHORIZE_NOTICES: Readonly<Record<string, string | undefined>> = {
  none: undefined,
  cancelled: m.notice_account_sign_in_cancelled(),
  signedIn: m.notice_account_signed_in(),
  failed: m.notice_account_sign_in_failed(),
  withdrawn: m.notice_account_sign_in_withdrawn(),
  used: m.notice_account_sign_in_link_used(),
  unknown: m.notice_account_sign_in_link_unknown(),
};

const AUTHORIZE_BROWSER_STEPS = [
  "YouSignIn",
  "YouUseThePasswordInstead",
  "TheAppCodeIsAccepted",
  "TheLinkOpensHere",
  "TheLinkOpensInAnotherBrowser",
  "RetryTimePasses",
  "YouTryAgainOnConsent",
  "OrphanAgesOut",
];

interface AuthorizeView {
  readonly row: string;
  readonly notice: string | undefined;
  readonly noticeB: string | undefined;
}

const authorizeExpected = (trace: readonly Step[]): AuthorizeView[] => {
  let last = { row: "out", notice: "none", noticeB: "none" };
  return trace.map(({ action, values }) => {
    const next = {
      row: values["row"] ?? last.row,
      notice: values["notice"] ?? last.notice,
      noticeB: values["noticeB"] ?? last.noticeB,
    };
    const shows =
      next.notice !== last.notice ||
      (action === "ACallback" && values["seen"] === "shown");
    const view = {
      row: AUTHORIZE_ROWS[next.row] ?? next.row,
      notice: shows ? AUTHORIZE_NOTICES[next.notice] : undefined,
      noticeB:
        next.noticeB === last.noticeB
          ? undefined
          : AUTHORIZE_NOTICES[next.noticeB],
    };
    last = next;
    return view;
  });
};

const authorizeShown = Effect.fnUntraced(function* (trace: readonly Step[]) {
  const pending = memoryPendingStore();
  let a: Vault = yield* vaultOn("vault-a", pending);
  const b: Vault = yield* vaultOn("vault-b", pending);
  let issued: CallbackParams = {};
  let delivered: CallbackParams = {};
  let attempt: string | undefined;
  const shown: AuthorizeView[] = [];
  for (const { action, values } of trace) {
    const before = yield* a.service.state;
    let notice: string | undefined;
    let noticeB: string | undefined;
    switch (action) {
      case "YouSelectSignIn": {
        yield* a.service.signIn;
        attempt = attemptOf(a);
        const started = yield* a.service.state;
        notice = startEndNotice(before, started);
        break;
      }
      case "YouCancel": {
        yield* a.service.cancelSignIn;
        const cancelled = yield* a.service.state;
        notice = attemptEndNotice(before, cancelled);
        break;
      }
      case "YouAllow":
        issued = {
          state: attempt,
          code: "CodeMarker",
          iss: SCRIPTED_CLOUD.issuer,
        };
        if (values["cbA"] === "code" || values["cbB"] === "code")
          delivered = issued;
        break;
      case "YouDeny":
        delivered = {
          state: attempt,
          error: "access_denied",
          iss: SCRIPTED_CLOUD.issuer,
        };
        break;
      case "TheIssuerIsWrong":
        delivered = { ...delivered, iss: OTHER_ISSUER };
        break;
      case "TheCallbackIsLost":
        delivered = {};
        break;
      case "YouOpenObsidianAgain":
        delivered = issued;
        break;
      case "VaultBHandsOver": {
        const outcome = yield* b.service.receiveCallback(delivered);
        const handed = yield* b.service.state;
        noticeB = callbackNotice(outcome, handed);
        break;
      }
      case "ACallback": {
        const outcome = yield* a.service.receiveCallback(delivered);
        const received = yield* a.service.state;
        notice = callbackNotice(outcome, received);
        delivered = {};
        break;
      }
      case "ObsidianRestarts":
        a = yield* vaultOn("vault-a", pending, {
          token: a.token,
          revoking: a.revoking,
        });
        break;
      case "YouSignOut":
        yield* a.service.signOut;
        break;
      case "YouSelectContinue": {
        const opened = a.browser.opened.length;
        yield* a.service.continueSignIn;
        assert.lengthOf(a.browser.opened, opened + 1);
        assert.strictEqual(attemptOf(a), attempt);
        break;
      }
      default:
        assert.include(AUTHORIZE_BROWSER_STEPS, action);
    }
    shown.push({ row: (yield* a.service.state)._tag, notice, noticeB });
  }
  return shown;
});

const step = (
  action: string,
  values: Readonly<Record<string, string>> = {},
): Step => ({ action, values });

const AUTHORIZE_PATHS: readonly (readonly [string, readonly Step[]])[] = [
  [
    "Authorize-K1: a sign-in link, Continue, Allow, the tokens, the link opened again, and a sign-out",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouSelectContinue"),
      step("YouSignIn"),
      step("TheLinkOpensHere"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
      step("YouOpenObsidianAgain", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "used", seen: "shown" }),
      step("YouSignOut", { row: "out", notice: "none" }),
    ],
  ],
  [
    "Authorize-K2: a password sign-in that the researcher denies, then allows",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouDeny", { cbA: "denied" }),
      step("ACallback", { row: "out", notice: "failed", seen: "shown" }),
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K3: a passkey sign-in cancelled in Obsidian and allowed in the browser after, then a new sign-in",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouCancel", { row: "out", notice: "cancelled" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "out", notice: "withdrawn", seen: "shown" }),
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K3: a sign-in cancelled in Obsidian before a restart and allowed in the browser after it names the cancelled sign-in once",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
      step("YouSignOut", { row: "out", notice: "none" }),
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouCancel", { row: "out", notice: "cancelled" }),
      step("ObsidianRestarts"),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "out", notice: "withdrawn", seen: "shown" }),
      step("YouOpenObsidianAgain", { cbA: "code" }),
      step("ACallback", { row: "out", notice: "unknown", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K4: a provider sign-in whose consent answers 429, then a callback from another issuer, then the callback opened again",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouAllow", { retryAt: "shown" }),
      step("RetryTimePasses", { retryAt: "passed" }),
      step("YouTryAgainOnConsent", { retryAt: "none" }),
      step("YouAllow", { cbA: "code" }),
      step("TheIssuerIsWrong"),
      step("ACallback", { row: "signingIn", notice: "failed", seen: "shown" }),
      step("YouOpenObsidianAgain", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K5-password: a password with an app code, then a restart and the link opened again while signed in",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("TheAppCodeIsAccepted"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
      step("ObsidianRestarts"),
      step("YouOpenObsidianAgain", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "none", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K5-link: a sign-in link that the cloud refuses, the password instead, and a callback that vault B hands over",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouUseThePasswordInstead"),
      step("TheAppCodeIsAccepted"),
      step("YouAllow", { cbB: "code" }),
      step("VaultBHandsOver", { cbA: "code", noticeB: "none" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K5-passkey: a lost callback and Open Obsidian again",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("TheCallbackIsLost", { cbA: "none" }),
      step("YouOpenObsidianAgain", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
    ],
  ],
  [
    "Authorize-K5-provider: a denied provider sign-in, then a Cancel",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouDeny", { cbA: "denied" }),
      step("ACallback", { row: "out", notice: "failed", seen: "shown" }),
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouCancel", { row: "out", notice: "cancelled" }),
    ],
  ],
  [
    "chart-az: Cancel, a new sign-in, sign-out, and a failed callback",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouCancel", { row: "out", notice: "cancelled" }),
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
      step("YouSignOut", { row: "out", notice: "none" }),
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouSignIn"),
      step("YouDeny", { cbA: "denied" }),
      step("ACallback", { row: "out", notice: "failed", seen: "shown" }),
    ],
  ],
  [
    "chart-az: the callback after Cancel names the cancelled sign-in once, and the same link again is not known",
    [
      step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
      step("YouCancel", { row: "out", notice: "cancelled" }),
      step("YouSignIn"),
      step("YouAllow", { cbA: "code" }),
      step("ACallback", { row: "out", notice: "withdrawn", seen: "shown" }),
      step("YouOpenObsidianAgain", { cbA: "code" }),
      step("ACallback", { row: "out", notice: "unknown", seen: "shown" }),
    ],
  ],
];

describe("the sign-in through the browser replays the paths of the Authorize model", () => {
  it.effect.each(AUTHORIZE_PATHS)("%s", ([, trace]) =>
    Effect.gen(function* () {
      const shown = yield* authorizeShown(trace);
      assert.deepStrictEqual(shown, authorizeExpected(trace));
    }),
  );

  it.effect(
    "Authorize-neg-unknownNotice: the link opened again after a restart shows no unknown-link notice while the vault is signed in (D7)",
    () =>
      Effect.gen(function* () {
        const control = [
          step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
          step("YouSignIn"),
          step("YouAllow", { cbA: "code" }),
          step("ACallback", { row: "in", notice: "signedIn", seen: "shown" }),
          step("ObsidianRestarts"),
          step("YouOpenObsidianAgain", { cbA: "code" }),
          step("ACallback", { row: "in", notice: "unknown", seen: "shown" }),
        ];
        const shown = yield* authorizeShown(control);
        assert.notDeepEqual(shown, authorizeExpected(control));
        assert.deepStrictEqual(shown.at(-1), {
          row: "SignedIn",
          notice: undefined,
          noticeB: undefined,
        });
      }),
  );

  it.effect(
    "Authorize-neg-noWithdrawn: the callback of a sign-in cancelled in Obsidian shows the Withdrawn notice",
    () =>
      Effect.gen(function* () {
        const control = [
          step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
          step("YouCancel", { row: "out", notice: "cancelled" }),
          step("YouSignIn"),
          step("YouAllow", { cbA: "code" }),
          step("ACallback", {
            row: "out",
            notice: "cancelled",
            seen: "silent",
          }),
        ];
        const shown = yield* authorizeShown(control);
        assert.notDeepEqual(shown, authorizeExpected(control));
        assert.strictEqual(
          shown.at(-1)?.notice,
          m.notice_account_sign_in_withdrawn(),
        );
      }),
  );

  it.effect(
    "Authorize-neg-issuerLogOnly: a callback from another issuer shows that the sign-in failed and keeps the sign-in",
    () =>
      Effect.gen(function* () {
        const control = [
          step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
          step("YouSignIn"),
          step("YouAllow", { cbA: "code" }),
          step("TheIssuerIsWrong"),
          step("ACallback", { row: "signingIn", seen: "silent" }),
        ];
        const shown = yield* authorizeShown(control);
        assert.notDeepEqual(shown, authorizeExpected(control));
        assert.deepStrictEqual(shown.at(-1), {
          row: "SigningIn",
          notice: m.notice_account_sign_in_failed(),
          noticeB: undefined,
        });
      }),
  );

  it.effect(
    "Authorize-neg-bShows: the vault that did not start the sign-in shows no notice when it hands the callback over",
    () =>
      Effect.gen(function* () {
        const control = [
          step("YouSelectSignIn", { row: "signingIn", notice: "none" }),
          step("YouSignIn"),
          step("YouAllow", { cbB: "code" }),
          step("VaultBHandsOver", { cbA: "code", noticeB: "failed" }),
        ];
        const shown = yield* authorizeShown(control);
        assert.notDeepEqual(shown, authorizeExpected(control));
        assert.strictEqual(shown.at(-1)?.noticeB, undefined);
      }),
  );
});

const codeIssued = answers.json(200, {
  device_code: "DeviceMarker",
  user_code: "ABCD-EFGH",
  verification_uri: `${SCRIPTED_CLOUD.accountOrigin}/device`,
  expires_in: 600,
  interval: 1,
});
const codeRefused: Scripted = Effect.succeed({
  status: 429,
  body: "",
  headers: { "retry-after": "600" },
});

const DIALOG_NOTICES: Readonly<Record<string, string | undefined>> = {
  expired: m.settings_account_code_expired(),
  signedIn: m.notice_account_signed_in(),
  deniedHere: m.notice_account_sign_in_failed(),
};

const SERVER_TOKEN_ANSWERS: Readonly<Record<string, Scripted>> = {
  YouAllow: granted,
  YouDeny: answers.json(400, { error: "access_denied" }),
  TenMinutesPass: answers.json(400, { error: "expired_token" }),
};

const DEVICE_PAGE_STEPS = [
  "YouOpenTheDevicePage",
  "YouSignInHere",
  "YouPressContinue",
  "YouMistypeTheCode",
  "YouTryAgain",
  "ThePageReadsTheStatus",
];

const dialogOf = (state: AccountState) => {
  switch (state._tag) {
    case "SignedIn":
      return "signedIn";
    case "SigningIn": {
      const { via } = state.attempt;
      return via._tag === "Refused"
        ? `refused429.${via.wait}`
        : via._tag === "Shown"
          ? "shown"
          : "getting";
    }
    case "SignedOut":
      return state.notice === "codeExpired"
        ? "expired"
        : state.notice === "failed"
          ? "deniedHere"
          : "closed";
  }
};

interface DialogView {
  readonly dlg: string;
  readonly notice: string | undefined;
}

const dialogExpected = (trace: readonly Step[]): DialogView[] => {
  let last = { dlg: "closed", startAt: "none" };
  return trace.map(({ values }) => {
    const next = {
      dlg: values["dlg"] ?? last.dlg,
      startAt: values["startAt"] ?? last.startAt,
    };
    const dlg =
      next.dlg === "cancelled"
        ? "closed"
        : next.dlg === "refused429"
          ? next.startAt === "passed"
            ? "refused429.ended"
            : "refused429.running"
          : next.dlg;
    const view = {
      dlg,
      notice: next.dlg === last.dlg ? undefined : DIALOG_NOTICES[next.dlg],
    };
    last = next;
    return view;
  });
};

const dialogShown = Effect.fnUntraced(function* (trace: readonly Step[]) {
  const a = yield* vaultOn("vault-a", memoryPendingStore());
  a.cloud.script.token = answers.json(400, { error: "authorization_pending" });
  let release: Deferred.Deferred<void> = yield* Deferred.make<void>();
  let answer: Scripted = codeIssued;
  a.cloud.script.device = Effect.suspend(() =>
    Effect.andThen(
      Deferred.await(release),
      Effect.suspend(() => answer),
    ),
  );
  let starting: Fiber.Fiber<void> = yield* Effect.forkChild(Effect.void);
  const shown: DialogView[] = [];
  for (const { action, values } of trace) {
    const before = yield* a.service.state;
    switch (action) {
      case "YouSelectUseACode":
        release = yield* Deferred.make<void>();
        starting = yield* Effect.forkChild(a.service.signInWithCode);
        yield* until(
          a,
          (state) =>
            state._tag === "SigningIn" && state.attempt.via._tag === "Getting",
        );
        break;
      case "CodeAnswer":
        answer = values["dlg"] === "refused429" ? codeRefused : codeIssued;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(starting);
        break;
      case "CodeAnswerLost":
        answer = answers.transport;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(starting);
        break;
      case "StartTimePasses":
        yield* TestClock.adjust(Duration.minutes(10));
        break;
      case "YouAllow":
      case "YouDeny":
      case "TenMinutesPass":
        a.cloud.script.token = SERVER_TOKEN_ANSWERS[action] ?? granted;
        break;
      case "ThePluginPolls":
        yield* TestClock.adjust(Duration.seconds(1));
        break;
      case "YouCancel":
        yield* a.service.cancelSignIn;
        break;
      default:
        assert.include(DEVICE_PAGE_STEPS, action);
    }
    const after = yield* a.service.state;
    shown.push({
      dlg: dialogOf(after),
      notice:
        (action.startsWith("CodeAnswer")
          ? startEndNotice(before, after)
          : undefined) ?? attemptEndNotice(before, after),
    });
  }
  return shown;
});

describe("the Sign-in dialog of a code replays the paths of the DeviceCode model", () => {
  it.effect.each<readonly [string, readonly Step[]]>([
    [
      "DeviceCode-design: a refused code shows the time to try again, Try again after it gets a code, and Allow signs in",
      [
        step("YouSelectUseACode", { dlg: "getting" }),
        step("CodeAnswer", { dlg: "refused429", startAt: "shown" }),
        step("StartTimePasses", { startAt: "passed" }),
        step("YouSelectUseACode", { dlg: "getting", startAt: "none" }),
        step("CodeAnswer", { dlg: "shown" }),
        step("YouOpenTheDevicePage"),
        step("YouSignInHere"),
        step("YouPressContinue"),
        step("YouAllow"),
        step("ThePluginPolls", { dlg: "signedIn" }),
      ],
    ],
    [
      "DeviceCode-design: a code request with no answer closes the dialog with no notice, and Use a code after it gets a code",
      [
        step("YouSelectUseACode", { dlg: "getting" }),
        step("CodeAnswerLost", { dlg: "cancelled" }),
        step("YouSelectUseACode", { dlg: "getting" }),
        step("CodeAnswer", { dlg: "shown" }),
      ],
    ],
    [
      "chart-dc: Cancel closes the dialog, an expired code says to start again, and a denied code ends as failed",
      [
        step("YouSelectUseACode", { dlg: "getting" }),
        step("CodeAnswer", { dlg: "shown" }),
        step("YouCancel", { dlg: "cancelled" }),
        step("YouSelectUseACode", { dlg: "getting" }),
        step("CodeAnswer", { dlg: "shown" }),
        step("TenMinutesPass"),
        step("ThePluginPolls", { dlg: "expired" }),
        step("YouSelectUseACode", { dlg: "getting" }),
        step("CodeAnswer", { dlg: "shown" }),
        step("YouOpenTheDevicePage"),
        step("YouSignInHere"),
        step("YouPressContinue"),
        step("YouDeny"),
        step("ThePluginPolls", { dlg: "deniedHere" }),
      ],
    ],
  ])("%s", ([, trace]) =>
    Effect.gen(function* () {
      const shown = yield* dialogShown(trace);
      assert.deepStrictEqual(shown, dialogExpected(trace));
    }),
  );
});

const PENDING_LINE = m.settings_account_sign_out_pending();

interface SignOutView {
  readonly row: string;
  readonly pendingLine: boolean;
}

const signOutExpected = (trace: readonly Step[]): SignOutView[] => {
  let last = { rowA: "in", rq: "none" };
  return trace.map(({ values }) => {
    const next = {
      rowA: values["rowA"] ?? last.rowA,
      rq: values["rq"] ?? last.rq,
    };
    last = next;
    return {
      row: next.rowA === "in" ? "SignedIn" : "SignedOut",
      pendingLine: next.rowA === "out" && next.rq === "queued",
    };
  });
};

const SIGN_OUT_PAGE_STEPS = [
  "YouConfirmOnThePage",
  "ThePageAnswer",
  "ThePageHangs",
  "ThePageTimesOut",
  "YouTryAgainOnThePage",
];

const signOutShown = Effect.fnUntraced(function* (trace: readonly Step[]) {
  const a = yield* vaultOn("vault-a", memoryPendingStore());
  yield* a.service.signIn;
  yield* a.service.receiveCallback({
    state: attemptOf(a),
    code: "CodeMarker",
    iss: SCRIPTED_CLOUD.issuer,
  });
  let release: Deferred.Deferred<Scripted> = yield* Deferred.make<Scripted>();
  a.cloud.script.revoke = Effect.flatten(
    Effect.suspend(() => Deferred.await(release)),
  );
  const signedInCalls = a.browser.calls.length;
  const returnToObsidian = Effect.suspend(() =>
    a.service.receiveSignedOut(
      new URL(a.browser.ended.at(-1) ?? "about:blank").searchParams.get(
        "state",
      ) ?? undefined,
    ),
  );
  let signingOut: Fiber.Fiber<void> = yield* Effect.forkChild(Effect.void);
  const shown: SignOutView[] = [];
  for (const { action } of trace) {
    switch (action) {
      case "YouSignOutInObsidian":
        signingOut = yield* Effect.forkChild(a.service.signOut);
        yield* until(a, (state) => state._tag === "SignedOut");
        break;
      case "RefreshRevokeAnswered":
        yield* Deferred.succeed(release, answers.json(200, {}));
        yield* Fiber.join(signingOut);
        release = yield* Deferred.make<Scripted>();
        break;
      case "RefreshRevokeRequestLost":
      case "RefreshRevokeAnswerLost":
        yield* Deferred.succeed(release, answers.transport);
        yield* Fiber.join(signingOut);
        release = yield* Deferred.make<Scripted>();
        break;
      case "AndroidBack":
      case "YouCancelOnThePage":
        yield* a.browser.back;
        break;
      case "TheSheetClosesItself":
        yield* returnToObsidian;
        break;
      default:
        assert.include(SIGN_OUT_PAGE_STEPS, action);
    }
    const state = yield* a.service.state;
    shown.push({
      row: state._tag,
      pendingLine: accountRows(state).some(
        ({ status }) => status === PENDING_LINE,
      ),
    });
  }
  return {
    shown,
    ended: a.browser.ended,
    returnToObsidian,
    closes: () =>
      a.browser.calls.slice(signedInCalls).filter((call) => call === "close"),
  };
});

describe("the sign-out of a vault replays the paths of the SignOut model", () => {
  it.effect.each<readonly [string, readonly Step[]]>([
    [
      "SignOut-desktop: the row shows the pending line until the revoke answers",
      [
        step("YouSignOutInObsidian", { rowA: "out", rq: "queued" }),
        step("RefreshRevokeAnswered", { rq: "done" }),
      ],
    ],
    [
      "chart-so-desktop: a lost revoke request keeps the pending line",
      [
        step("YouSignOutInObsidian", { rowA: "out", rq: "queued" }),
        step("RefreshRevokeRequestLost", { rq: "queued" }),
      ],
    ],
  ])("%s", ([, trace]) =>
    Effect.gen(function* () {
      const { shown } = yield* signOutShown(trace);
      assert.deepStrictEqual(shown, signOutExpected(trace));
    }),
  );

  it.effect.each<readonly [string, readonly Step[]]>([
    [
      "SignOut-mobile: the page asks, the session ends, and the page closes itself after the return",
      [
        step("YouSignOutInObsidian", {
          rowA: "out",
          rq: "queued",
          sheet: "ask",
        }),
        step("YouConfirmOnThePage", { sheet: "busy" }),
        step("ThePageAnswer", { sheet: "done" }),
        step("TheSheetClosesItself", { sheet: "closed" }),
        step("RefreshRevokeAnswered", { rq: "done" }),
      ],
    ],
    [
      "chart-so-mobile: Back closes the page, so a return after it sends no close",
      [
        step("YouSignOutInObsidian", {
          rowA: "out",
          rq: "queued",
          sheet: "ask",
        }),
        step("AndroidBack", { sheet: "closed" }),
        step("RefreshRevokeAnswered", { rq: "done" }),
      ],
    ],
  ])("%s", ([name, trace]) =>
    Effect.gen(function* () {
      const { shown, ended, returnToObsidian, closes } =
        yield* signOutShown(trace);
      assert.deepStrictEqual(shown, signOutExpected(trace));
      assert.lengthOf(ended, 1);
      if (name.startsWith("chart-so-mobile")) {
        yield* returnToObsidian;
        assert.deepStrictEqual(closes(), []);
      } else assert.deepStrictEqual(closes(), ["close"]);
    }),
  );

  it.effect(
    "SignOut-neg-noPendingLine: the row shows the pending line while the revocation of the sign-out waits",
    () =>
      Effect.gen(function* () {
        const control = [
          step("YouSignOutInObsidian", { rowA: "out", rq: "queued" }),
        ];
        const { shown } = yield* signOutShown(control);
        assert.deepStrictEqual(shown, signOutExpected(control));
        assert.isTrue(shown[0]?.pendingLine);
      }),
  );

  it.effect(
    "SignOut-neg-dropOnNoAnswer: a revoke request with no answer keeps the revocation and the pending line",
    () =>
      Effect.gen(function* () {
        const control = [
          step("YouSignOutInObsidian", { rowA: "out", rq: "queued" }),
          step("RefreshRevokeRequestLost", { rq: "done" }),
        ];
        const { shown } = yield* signOutShown(control);
        assert.notDeepEqual(shown, signOutExpected(control));
        assert.isTrue(shown.at(-1)?.pendingLine);
      }),
  );
});

const NOT_IN_THE_PLUGIN: Readonly<Record<string, string>> = {
  "Authorize-neg-linkElsewhere": "not in the plugin: ticket 51",
  "Authorize-neg-noRetryAt": "not in the plugin: ticket 60",
  "chart-ac": "not in the plugin: ticket 48",
  "SignOut-u5": "not in the plugin: ticket 56",
  "SignOut-neg-noPatch": "not in the plugin: ticket 56",
  "SignOut-neg-noRead": "not in the plugin: ticket 56",
  "SignOut-neg-noTryAgain": "not in the plugin: ticket 56",
  "SignOut-neg-optimistic": "not in the plugin: ticket 56",
  "SignOut-neg-u5-noTimeout": "not in the plugin: ticket 56",
};

describe("the model configs with no plugin part", () => {
  it.each(Object.entries(NOT_IN_THE_PLUGIN))("%s: %s", (config, owner) => {
    assert.match(owner, /^not in the plugin: ticket \d+$/);
    assert.isFalse(
      AUTHORIZE_PATHS.some(([name]) => name.startsWith(`${config}:`)),
    );
  });
});
