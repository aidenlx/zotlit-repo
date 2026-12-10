import type { Redacted } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";

import type { WebdavLogin } from "./file-sync.ts";

export type FailReason =
  | "offline"
  | "denied"
  | "expired"
  | "plan-required"
  | "failed";

export interface UserCode {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string | undefined;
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
  | {
      readonly _tag: "Approved";
      readonly accessToken: Redacted.Redacted<string>;
    }
  | { readonly _tag: "Failed"; readonly reason: FailReason };

export type MintAnswer =
  | { readonly _tag: "Minted"; readonly login: WebdavLogin }
  | { readonly _tag: "Failed"; readonly reason: FailReason };

export type FlowEvent =
  | { readonly _tag: "Start"; readonly otherServer: string | undefined }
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

export declare function step(flow: Flow, event: FlowEvent): Flow;

export declare function decodeDeviceCode(
  status: number,
  body: unknown,
):
  | { readonly _tag: "Issued"; readonly code: DeviceCode }
  | { readonly _tag: "Failed"; readonly reason: FailReason };

export declare function decodeTokenPoll(
  status: number,
  body: unknown,
): TokenPoll;

export declare function decodeMint(status: number, body: unknown): MintAnswer;

export interface SignInDeps {
  readonly line: WorkerLine;
  readonly clientVersion: string;
  readonly credentialName: string;
  readonly fetch: typeof fetch;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  readonly now: () => number;
  readonly openPage: (url: string) => void;
  readonly signal: AbortSignal;
}

export declare function signInAndMint(
  deps: SignInDeps,
  dispatch: (event: FlowEvent) => Flow,
): Promise<WebdavLogin | undefined>;
