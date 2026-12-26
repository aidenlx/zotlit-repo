import type { AccountWithoutKey } from "@zotlit/obsidian-kit/account-zotero.ts";
import { accountZoteroText } from "@zotlit/obsidian-kit/account-zotero.ts";
import { dateTimeText } from "@zotlit/obsidian-kit/date-text.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackBinaryRefusal } from "@zotlit/resource-pack/status.ts";
import { dataSize } from "@zotlit/shared/storage-usage";
import type {
  WebSyncProblem,
  WebSyncStatus,
} from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import { packRelease, PACKS } from "#core/managed-binary/resource-pack.ts";

export type SyncPhase =
  | { readonly kind: "starting" }
  | { readonly kind: "rate-wait"; readonly until: Temporal.Instant }
  | {
      readonly kind: "download";
      readonly done: number;
      readonly total: number | null;
    }
  | {
      readonly kind: "apply";
      readonly done: number;
      readonly total: number;
    }
  | { readonly kind: "waiting" };

export type OnlineLibraryStatus =
  | { readonly kind: "file-source" }
  /**
   * `hidden` when this device keeps a library that a key opens again.
   * `keyGone` when the keychain no longer holds the chosen key.
   */
  | {
      readonly kind: "no-key";
      readonly hidden?: true;
      readonly signIn?: true;
      readonly keyGone?: true;
    }
  /** The account is signed in, but the researcher removed the data of this device. */
  | { readonly kind: "off" }
  /** The signed-in account gives no key, and no library opens without one. */
  | { readonly kind: "no-account-key"; readonly state: AccountWithoutKey }
  /** The stored library belongs to another Zotero user, so it stays closed. */
  | { readonly kind: "other-user"; readonly accountUserID: number }
  | { readonly kind: "pack"; readonly refusal: PackBinaryRefusal }
  | { readonly kind: "code-unreadable" }
  | { readonly kind: "starting" }
  | { readonly kind: "stopped" }
  | { readonly kind: "device-record"; readonly message: string }
  | {
      readonly kind: "running";
      readonly sync: WebSyncStatus;
      readonly account: string | null;
      readonly serverSchemaVersion: number | null;
      /** Why the open library does not sync. */
      readonly withoutKey?: AccountWithoutKey | null;
      readonly fromAccount?: boolean;
    };

type RunningStatus = Extract<OnlineLibraryStatus, { readonly kind: "running" }>;

export function accountWithoutKeyOf(
  status: OnlineLibraryStatus,
): AccountWithoutKey | null {
  if (status.kind === "no-account-key") return status.state;
  return (status.kind === "running" && status.withoutKey) || null;
}

export function accountStepOf(
  status: OnlineLibraryStatus,
): "sign-in" | "connect" | null {
  if (status.kind === "no-key") return status.signIn ? "sign-in" : null;
  const state = accountWithoutKeyOf(status)?.kind;
  if (state === "not-connected" || state === "refused") return "connect";
  return status.kind === "running" && status.fromAccount && keyRefused(status)
    ? "connect"
    : null;
}

export function awaitsConnection(status: OnlineLibraryStatus): boolean {
  return (
    accountWithoutKeyOf(status) !== null || accountStepOf(status) === "connect"
  );
}

export function deviceKeyRefused(status: OnlineLibraryStatus): boolean {
  return status.kind === "running" && !status.fromAccount && keyRefused(status);
}

function keyRefused({ sync }: RunningStatus): boolean {
  return (
    !sync.syncing &&
    (sync.problem?._tag === "key-invalid" || sync.problem?._tag === "no-access")
  );
}

export type KeyProblem = "key-invalid" | "no-access" | "account-changed";
type ShownProblem = WebSyncProblem | { readonly _tag: KeyProblem };

export function accessProblemText(
  status: OnlineLibraryStatus,
  keyProblem: KeyProblem | null,
): string | null {
  switch (status.kind) {
    case "file-source":
    case "starting":
      return null;
    case "running": {
      const { withoutKey, fromAccount } = status;
      if (withoutKey && (keyProblem || withoutKey.kind !== "unavailable"))
        return accountZoteroText(withoutKey);
      return keyProblem && syncProblemText({ _tag: keyProblem }, fromAccount);
    }
    default:
      return statusText(status, formatSyncTime);
  }
}

export function formatSyncTime(instant: Temporal.Instant): string {
  return dateTimeText(instant);
}

export function lastSyncOf(sync: WebSyncStatus): Temporal.Instant | null {
  let last: Temporal.Instant | null = null;
  for (const { lastSync } of sync.libraries) {
    if (
      lastSync &&
      (last === null || Temporal.Instant.compare(lastSync, last) > 0)
    )
      last = lastSync;
  }
  return last;
}

export function problemText(problem: ShownProblem): string {
  switch (problem._tag) {
    case "key-invalid":
      return m.settings_online_problem_key_invalid();
    case "no-access":
      return m.settings_online_problem_no_access();
    case "account-changed":
      return m.settings_online_problem_account_changed();
    case "network":
      return m.settings_online_problem_network();
    case "rate-limited":
      return m.settings_online_problem_rate_limited();
    case "protocol":
      return m.settings_online_problem_protocol();
    case "storage":
      return problem.reason === "full"
        ? m.settings_online_problem_storage_full()
        : m.settings_online_problem_storage_failed();
    case "libraries-failed":
      return m.settings_online_problem_libraries_failed();
    case "stopped":
      return m.settings_online_problem_stopped();
  }
}

function accountProblemText(problem: ShownProblem): string {
  switch (problem._tag) {
    case "key-invalid":
      return m.account_zotero_key_refused();
    case "no-access":
      return m.account_zotero_no_access();
    case "account-changed":
      return m.settings_online_status_other_user();
    default:
      return problemText(problem);
  }
}

const syncProblemText = (problem: ShownProblem, fromAccount = false) =>
  (fromAccount ? accountProblemText : problemText)(problem);

export function syncPhaseOf(sync: WebSyncStatus): SyncPhase | null {
  const { progress } = sync;
  if (!sync.syncing) return null;
  if (progress?.phase === "waiting") return { kind: "waiting" };
  if (progress?.phase === "apply")
    return { kind: "apply", done: progress.done, total: progress.total };
  if (sync.rateWaitUntil)
    return { kind: "rate-wait", until: sync.rateWaitUntil };
  if (progress === null) return { kind: "starting" };
  return { kind: "download", done: progress.done, total: progress.total };
}

function syncPhaseLines(
  phase: SyncPhase,
  formatTime: (instant: Temporal.Instant) => string,
): string[] {
  switch (phase.kind) {
    case "starting":
      return [m.settings_online_status_syncing()];
    case "rate-wait":
      return [
        m.settings_online_status_rate_wait({ time: formatTime(phase.until) }),
      ];
    case "download":
      return [
        phase.total === null
          ? m.settings_online_status_downloaded({ done: String(phase.done) })
          : m.settings_online_status_downloading({
              done: String(phase.done),
              total: String(phase.total),
            }),
      ];
    case "waiting":
      return [m.settings_online_status_waiting()];
    case "apply":
      return [
        m.settings_online_status_applying({
          done: String(phase.done),
          total: String(phase.total),
        }),
        m.settings_online_status_searches_wait(),
      ];
  }
}

function packText(refusal: PackBinaryRefusal): string {
  const pack = PACKS.core.name;
  const size = dataSize(packRelease("core").bytes);
  switch (refusal.kind) {
    case "pack-absent":
      return m.settings_resource_pack_status_absent({ pack, size });
    case "pack-outdated":
      return m.settings_resource_pack_status_pack_outdated({ pack, size });
    case "plugin-outdated":
      return m.settings_resource_pack_status_plugin_outdated({ pack });
    case "pack-damaged":
      return m.settings_resource_pack_status_damaged({ pack, size });
    case "failed":
      return m.settings_online_status_pack_failed();
  }
}

function syncText(
  { sync, fromAccount }: RunningStatus,
  formatTime: (instant: Temporal.Instant) => string,
): string {
  const phase = syncPhaseOf(sync);
  if (phase) return syncPhaseLines(phase, formatTime).join(" ");
  const outcome = sync.problem
    ? withLastGood(syncProblemText(sync.problem, fromAccount), sync, formatTime)
    : syncedText(sync, formatTime);
  return sync.fileProblem
    ? `${outcome} ${fileProblemText(sync, sync.fileProblem)}`
    : outcome;
}

export function fileProblemKeepsLibrary(
  sync: WebSyncStatus,
  problem: WebSyncProblem,
): problem is Extract<WebSyncProblem, { readonly _tag: "storage" }> {
  return problem._tag === "storage" && lastSyncOf(sync) !== null;
}

function fileProblemText(sync: WebSyncStatus, problem: WebSyncProblem): string {
  if (!fileProblemKeepsLibrary(sync, problem)) return problemText(problem);
  return problem.reason === "full"
    ? m.settings_online_file_problem_storage_full()
    : m.settings_online_file_problem_storage_failed();
}

function syncedText(
  sync: WebSyncStatus,
  formatTime: (instant: Temporal.Instant) => string,
): string {
  const last = lastSyncOf(sync);
  return last
    ? m.settings_online_status_up_to_date({ time: formatTime(last) })
    : m.settings_online_status_never_synced();
}

const withLastGood = (
  text: string,
  sync: WebSyncStatus,
  formatTime: (instant: Temporal.Instant) => string,
) => {
  const last = lastSyncOf(sync);
  return last
    ? `${text} ${m.settings_online_status_last_good({ time: formatTime(last) })}`
    : text;
};

function noKeyText({
  hidden,
  signIn,
  keyGone,
}: Extract<OnlineLibraryStatus, { readonly kind: "no-key" }>): string {
  if (keyGone) return m.settings_online_status_key_gone();
  if (hidden)
    return signIn
      ? m.settings_online_status_hidden()
      : m.settings_online_status_hidden_key();
  return signIn
    ? m.settings_online_status_sign_in()
    : m.settings_online_status_no_key();
}

export function statusText(
  status: OnlineLibraryStatus,
  formatTime: (instant: Temporal.Instant) => string,
): string {
  switch (status.kind) {
    case "file-source":
      return "";
    case "no-key":
      return noKeyText(status);
    case "off":
      return m.settings_online_status_off();
    case "no-account-key":
      return accountZoteroText(status.state);
    case "other-user":
      return m.settings_online_status_other_user();
    case "pack":
      return packText(status.refusal);
    case "code-unreadable":
      return m.settings_online_status_code_unreadable();
    case "starting":
      return m.settings_online_status_starting();
    case "stopped":
      return m.settings_online_status_stopped();
    case "device-record":
      return status.message;
    case "running":
      return status.withoutKey
        ? withLastGood(
            accountZoteroText(status.withoutKey),
            status.sync,
            formatTime,
          )
        : syncText(status, formatTime);
  }
}

export function isProblem(status: OnlineLibraryStatus): boolean {
  switch (status.kind) {
    case "pack":
    case "code-unreadable":
    case "stopped":
    case "device-record":
    case "no-account-key":
    case "other-user":
      return true;
    case "running":
      return (
        Boolean(status.withoutKey) ||
        (!status.sync.syncing &&
          ((status.sync.problem !== null &&
            status.sync.problem._tag !== "stopped") ||
            status.sync.fileProblem !== undefined))
      );
    default:
      return false;
  }
}

export interface LibrarySourceActions {
  readonly syncNow: boolean;
  readonly stopSync: boolean;
  readonly replace: number | null;
  readonly remove: boolean;
}

export type SyncStopState = "requested" | "confirmed" | "refused" | "failed";

export interface SyncStop {
  readonly syncId: number;
  readonly state: SyncStopState;
}

export interface LibrarySourceView {
  readonly selected: "file" | "web-api";
  readonly status: OnlineLibraryStatus;
  readonly actions: LibrarySourceActions;
  readonly stop?: SyncStop | null;
}

export function runningSyncOf(status: OnlineLibraryStatus): number | null {
  return status.kind === "running" && status.sync.syncing
    ? status.sync.syncId
    : null;
}

function stopOffered(
  status: OnlineLibraryStatus,
  stop: SyncStop | null,
): boolean {
  const phase = status.kind === "running" ? syncPhaseOf(status.sync) : null;
  return (
    phase !== null &&
    phase.kind !== "apply" &&
    phase.kind !== "waiting" &&
    (stop === null || stop.state === "failed")
  );
}

export function viewOf(facts: {
  readonly selected: "file" | "web-api";
  readonly status: OnlineLibraryStatus;
  readonly replace: number | null;
  readonly removal: boolean;
  readonly stop?: SyncStop | null;
}): LibrarySourceView {
  const { status, removal } = facts;
  const stop =
    facts.stop && facts.stop.syncId === runningSyncOf(status)
      ? { syncId: facts.stop.syncId, state: facts.stop.state }
      : null;
  return {
    selected: facts.selected,
    status,
    stop,
    actions: {
      syncNow: !(
        removal ||
        status.kind === "file-source" ||
        status.kind === "starting" ||
        status.kind === "no-key" ||
        status.kind === "off" ||
        status.kind === "other-user" ||
        (status.kind === "running" && status.sync.syncing)
      ),
      stopSync: stopOffered(status, stop),
      replace: removal
        ? null
        : status.kind === "other-user"
          ? status.accountUserID
          : facts.replace,
      remove: true,
    },
  };
}
