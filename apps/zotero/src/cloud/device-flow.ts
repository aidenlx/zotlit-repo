import type { FluentMessageId } from "#types/fluent.ts";
import { getLogger } from "@logtape/logtape";
import type { Redacted } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";

import type { CloudHttp } from "./cloud-api.ts";
import {
  CodeExpired,
  mintCredential,
  pollToken,
  requestDeviceCode,
  signInPost,
} from "./cloud-api.ts";
import type { FileSyncState, WebdavLogin } from "./file-sync.ts";
import type { SignInPage } from "./sign-in-page.ts";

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
  readonly page: SignInPage;
  readonly expiresAt: number;
  readonly intervalMs: number;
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

export interface DeviceCode extends Omit<UserCode, "expiresAt"> {
  readonly deviceCode: Redacted.Redacted<string>;
  readonly expiresInMs: number;
}

export type TokenPoll =
  | { readonly _tag: "Pending" }
  | { readonly _tag: "SlowDown" }
  | { readonly _tag: "Unanswered" }
  | {
      readonly _tag: "Approved";
      readonly accessToken: Redacted.Redacted<string>;
    }
  | { readonly _tag: "Failed"; readonly reason: FailReason };

export type MintAnswer =
  | { readonly _tag: "Minted"; readonly login: WebdavLogin }
  | { readonly _tag: "Refused"; readonly reason: "failed" | "plan-required" }
  | { readonly _tag: "Unknown" };

export type FlowEvent =
  | { readonly _tag: "Start"; readonly otherServer: string | undefined }
  | { readonly _tag: "AccountChecked" }
  | { readonly _tag: "Confirmed" }
  | { readonly _tag: "Cancel" }
  | {
      readonly _tag: "CodeIssued";
      readonly code: DeviceCode;
      readonly now: number;
    }
  | { readonly _tag: "Polled"; readonly answer: TokenPoll }
  | { readonly _tag: "Minted" }
  | { readonly _tag: "Written" }
  | { readonly _tag: "Verified" }
  | { readonly _tag: "Failed"; readonly reason: FailReason }
  | { readonly _tag: "Stopped" };

const SLOW_DOWN_MS = 5000;
const MAX_UNANSWERED_INTERVAL_MS = 60_000;

const logger = getLogger(["zotlit", "zotero", "cloud"]);

export function initialFlow(state: FileSyncState): Flow {
  if (state._tag === "AccountCheck")
    return { _tag: "Failed", reason: "mint-unknown" };
  return state._tag === "InUse"
    ? { _tag: "InUse", justMade: false }
    : { _tag: "Idle" };
}

function afterPoll(
  flow: Extract<Flow, { _tag: "Code" }>,
  answer: TokenPoll,
): Flow {
  switch (answer._tag) {
    case "Pending":
      return flow;
    case "SlowDown":
      return { ...flow, intervalMs: flow.intervalMs + SLOW_DOWN_MS };
    case "Unanswered":
      return {
        ...flow,
        intervalMs: Math.max(
          flow.intervalMs,
          Math.min(flow.intervalMs * 2, MAX_UNANSWERED_INTERVAL_MS),
        ),
      };
    case "Approved":
      return { _tag: "Minting" };
    case "Failed":
      return { _tag: "Failed", reason: answer.reason };
  }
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
    case "CodeIssued": {
      if (flow._tag !== "Requesting") return flow;
      const { deviceCode: _, expiresInMs, ...code } = event.code;
      return { _tag: "Code", ...code, expiresAt: event.now + expiresInMs };
    }
    case "Polled":
      return flow._tag === "Code" ? afterPoll(flow, event.answer) : flow;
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

export interface SignInDeps extends CloudHttp {
  readonly line: WorkerLine;
  readonly clientVersion: string;
  readonly credentialName: string;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly openPage: (page: SignInPage) => void;
}

export async function signInAndMint(
  deps: SignInDeps,
  dispatch: (event: FlowEvent) => Flow,
): Promise<WebdavLogin | undefined> {
  try {
    const issued = await requestDeviceCode(
      signInPost(deps, Infinity),
      deps.line,
    );
    if (issued._tag === "Failed") {
      logger.warning("device code refused");
      dispatch(issued);
      return undefined;
    }
    let flow = dispatch({
      _tag: "CodeIssued",
      code: issued.code,
      now: deps.now(),
    });
    if (flow._tag !== "Code") return undefined;
    logger.debug("waiting for approval of the device code");
    const post = signInPost(deps, flow.expiresAt);
    deps.openPage(flow.page);
    while (flow._tag === "Code") {
      const left = flow.expiresAt - deps.now();
      if (left > 0)
        await deps.sleep(Math.min(flow.intervalMs, left), deps.signal);
      if (deps.now() >= flow.expiresAt) {
        dispatch({ _tag: "Failed", reason: "expired" });
        return undefined;
      }
      const answer = await pollToken(
        post,
        deps.line,
        issued.code.deviceCode,
      ).catch((error: unknown): TokenPoll => {
        if (deps.signal.aborted || error instanceof CodeExpired) throw error;
        return { _tag: "Unanswered" };
      });
      logger.debug("polled the token endpoint", { answer: answer._tag });
      flow = dispatch({ _tag: "Polled", answer });
      if (answer._tag === "Approved" && flow._tag === "Minting") {
        const minted = await mintCredential(post, deps.line, {
          accessToken: answer.accessToken,
          name: deps.credentialName,
          clientVersion: deps.clientVersion,
        });
        logger.debug("asked for a WebDAV credential", { answer: minted._tag });
        if (deps.signal.aborted) return undefined;
        if (minted._tag === "Minted") {
          dispatch({ _tag: "Minted" });
          return minted.login;
        }
        dispatch({
          _tag: "Failed",
          reason: minted._tag === "Unknown" ? "mint-unknown" : minted.reason,
        });
        return undefined;
      }
    }
    if (flow._tag === "Failed") {
      logger.info("sign-in ended", { reason: flow.reason });
    }
    return undefined;
  } catch (error) {
    if (deps.signal.aborted) return undefined;
    logger.warning("could not reach ZotLit Cloud", { error });
    dispatch({
      _tag: "Failed",
      reason: error instanceof CodeExpired ? "expired" : "offline",
    });
    return undefined;
  }
}
