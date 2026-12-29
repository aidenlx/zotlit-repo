import type { WebdavLogin } from "#kit/credential-store.ts";
import type { LaunchError } from "#kit/launcher.ts";
import type { FluentMessageId } from "#types/fluent.ts";
import { Clock, Effect, Result } from "effect";

import type { AccountPage } from "@zotlit/device-grant/cloud.ts";
import { pollDeviceToken } from "@zotlit/device-grant/code-poll.ts";

import { CompanionCloud } from "./cloud-api.ts";
import type { FileSyncState } from "./file-sync.ts";

export type FailReason =
  | "offline"
  | "denied"
  | "expired"
  | "plan-required"
  | "mint-unknown"
  | "not-saved"
  | "failed";

export interface UserCode {
  readonly userCode: string;
  readonly page: AccountPage;
}

export type Flow =
  | { readonly _tag: "Idle" }
  | { readonly _tag: "Confirm"; readonly server: string }
  | { readonly _tag: "Requesting" }
  | ({ readonly _tag: "Code" } & UserCode)
  | { readonly _tag: "Minting" }
  | { readonly _tag: "Writing" }
  | { readonly _tag: "Verifying" }
  | { readonly _tag: "InUse"; readonly justMade: boolean }
  | { readonly _tag: "Failed"; readonly reason: FailReason };

export type MintAnswer =
  | { readonly _tag: "Minted"; readonly login: WebdavLogin }
  | {
      readonly _tag: "Refused";
      readonly reason: "expired" | "failed" | "plan-required";
    }
  | { readonly _tag: "Unknown" };

export type FlowEvent =
  | { readonly _tag: "Start"; readonly otherServer: string | undefined }
  | { readonly _tag: "AccountChecked" }
  | { readonly _tag: "Confirmed" }
  | { readonly _tag: "Cancel" }
  | { readonly _tag: "CodeIssued"; readonly code: UserCode }
  | { readonly _tag: "Approved" }
  | { readonly _tag: "Minted" }
  | { readonly _tag: "Written" }
  | { readonly _tag: "Verified" }
  | { readonly _tag: "Failed"; readonly reason: FailReason }
  | { readonly _tag: "Stopped" };

export function initialFlow(state: FileSyncState): Flow {
  if (state._tag === "AccountCheck")
    return { _tag: "Failed", reason: "mint-unknown" };
  return state._tag === "InUse"
    ? { _tag: "InUse", justMade: false }
    : { _tag: "Idle" };
}

function needsAccountCheck(flow: Flow): boolean {
  return flow._tag === "Failed" && flow.reason === "mint-unknown";
}

// The pane can close while the server is creating a credential.
export function accountCheckPending(flow: Flow): boolean {
  return flow._tag === "Minting" || needsAccountCheck(flow);
}

function canStart(flow: Flow): boolean {
  return (
    flow._tag === "Idle" || (flow._tag === "Failed" && !needsAccountCheck(flow))
  );
}

export function step(flow: Flow, event: FlowEvent): Flow {
  switch (event._tag) {
    case "Start":
      if (!canStart(flow)) return flow;
      return event.otherServer === undefined
        ? { _tag: "Requesting" }
        : { _tag: "Confirm", server: event.otherServer };
    case "AccountChecked":
      return needsAccountCheck(flow) ? { _tag: "Idle" } : flow;
    case "Confirmed":
      return flow._tag === "Confirm" ? { _tag: "Requesting" } : flow;
    case "Cancel":
      return flow._tag === "Confirm" ||
        flow._tag === "Requesting" ||
        flow._tag === "Code"
        ? { _tag: "Idle" }
        : flow;
    case "CodeIssued":
      return flow._tag === "Requesting"
        ? { _tag: "Code", ...event.code }
        : flow;
    case "Approved":
      return flow._tag === "Code" ? { _tag: "Minting" } : flow;
    case "Minted":
      return flow._tag === "Minting" ? { _tag: "Writing" } : flow;
    case "Written":
      return flow._tag === "Writing" ? { _tag: "Verifying" } : flow;
    case "Verified":
      return flow._tag === "Verifying"
        ? { _tag: "InUse", justMade: true }
        : flow;
    case "Failed":
      return flow._tag === "Idle" ||
        flow._tag === "InUse" ||
        needsAccountCheck(flow)
        ? flow
        : { _tag: "Failed", reason: event.reason };
    case "Stopped":
      return flow._tag === "InUse" ? { _tag: "Idle" } : flow;
  }
}

const FAILURE_TEXT = {
  offline: "zotlit-prefs-cloud-failed-offline",
  denied: "zotlit-prefs-cloud-failed-denied",
  expired: "zotlit-prefs-cloud-failed-expired",
  "plan-required": "zotlit-prefs-cloud-failed-plan",
  "mint-unknown": "zotlit-prefs-cloud-failed-mint-unknown",
  "not-saved": "zotlit-prefs-cloud-failed-not-saved",
  failed: "zotlit-prefs-cloud-failed",
} as const satisfies Record<FailReason, FluentMessageId>;

const BUSY_TEXT: Partial<Record<Flow["_tag"], FluentMessageId>> = {
  Requesting: "zotlit-prefs-cloud-requesting",
  Minting: "zotlit-prefs-cloud-minting",
  Writing: "zotlit-prefs-cloud-verifying",
  Verifying: "zotlit-prefs-cloud-verifying",
};

export interface PaneView {
  readonly idle: boolean;
  readonly status: FluentMessageId | undefined;
  readonly failure:
    | {
        readonly text: FluentMessageId;
        readonly pricing: boolean;
        readonly account: boolean;
        readonly checkAccount: boolean;
      }
    | undefined;
  readonly userCode: string | undefined;
  readonly inUse: { readonly justMade: boolean } | undefined;
}

export function paneView(flow: Flow): PaneView {
  return {
    idle: canStart(flow),
    status: BUSY_TEXT[flow._tag],
    failure:
      flow._tag === "Failed"
        ? {
            text: FAILURE_TEXT[flow.reason],
            pricing: flow.reason === "plan-required",
            account: flow.reason === "not-saved" || needsAccountCheck(flow),
            checkAccount: needsAccountCheck(flow),
          }
        : undefined,
    userCode: flow._tag === "Code" ? flow.userCode : undefined,
    inUse: flow._tag === "InUse" ? { justMade: flow.justMade } : undefined,
  };
}

export function refreshedFlow(flow: Flow, state: FileSyncState): Flow {
  const settled =
    flow._tag === "Idle" || flow._tag === "Failed" || flow._tag === "InUse";
  if (!settled) return flow;
  if (
    needsAccountCheck(flow) !== (state._tag === "AccountCheck") ||
    (flow._tag === "InUse") !== (state._tag === "InUse")
  )
    return initialFlow(state);
  return flow;
}

export interface SignInDeps<R = never> {
  readonly credentialName: string;
  readonly openPage: (page: AccountPage) => Effect.Effect<void, LaunchError>;
  /** Runs to its end even when the pane closes: Zotero then holds the login. */
  readonly keepLogin: (login: WebdavLogin) => Effect.Effect<void, never, R>;
}

const END_REASONS = {
  failed: "failed",
  denied: "denied",
  codeExpired: "expired",
} as const satisfies Record<string, FailReason>;

export const signIn = Effect.fnUntraced(function* <R>(
  { credentialName, openPage, keepLogin }: SignInDeps<R>,
  dispatch: (event: FlowEvent) => Effect.Effect<Flow>,
) {
  const cloud = yield* CompanionCloud;
  const requested = yield* Effect.result(cloud.requestDeviceCode);
  if (Result.isFailure(requested)) {
    const { reason: category, status } = requested.failure;
    const lost = category === "transport";
    yield* Effect.logWarning(
      lost ? "could not reach ZotLit Cloud" : "device code refused",
    ).pipe(
      Effect.annotateLogs({
        category,
        ...(status === undefined ? {} : { status }),
      }),
    );
    yield* dispatch({ _tag: "Failed", reason: lost ? "offline" : "failed" });
    return;
  }
  const code = requested.success;
  const issuedAt = yield* Clock.currentTimeMillis;
  const shown = yield* dispatch({
    _tag: "CodeIssued",
    code: { userCode: code.userCode, page: code.verificationUriComplete },
  });
  if (shown._tag !== "Code") return;
  yield* Effect.logDebug("waiting for approval of the device code");
  yield* openPage(shown.page);

  const logPoll = (answer: string) =>
    Effect.logDebug("polled the token endpoint").pipe(
      Effect.annotateLogs({ answer }),
    );
  const polled = yield* pollDeviceToken({
    code,
    issuedAt,
    token: (deviceCode) =>
      cloud.deviceToken(deviceCode).pipe(
        Effect.tap(() => logPoll("approved")),
        Effect.tapError(({ deviceAnswer, reason }) =>
          logPoll(deviceAnswer ?? reason),
        ),
      ),
  });
  if (polled._tag === "End") {
    const reason = END_REASONS[polled.notice];
    yield* Effect.logInfo("sign-in ended").pipe(
      Effect.annotateLogs({ reason }),
    );
    yield* dispatch({ _tag: "Failed", reason });
    return;
  }

  const approved = yield* dispatch({ _tag: "Approved" });
  if (approved._tag !== "Minting") return;
  const minted = yield* cloud.mintCredential(
    { accessToken: polled.tokens, name: credentialName },
    issuedAt + code.expiresInSeconds * 1000,
  );
  yield* Effect.logDebug("asked for a WebDAV credential").pipe(
    Effect.annotateLogs({ answer: minted._tag }),
  );
  if (minted._tag !== "Minted") {
    yield* dispatch({
      _tag: "Failed",
      reason: minted._tag === "Unknown" ? "mint-unknown" : minted.reason,
    });
    return;
  }
  yield* Effect.uninterruptible(
    Effect.andThen(dispatch({ _tag: "Minted" }), keepLogin(minted.login)),
  );
});
