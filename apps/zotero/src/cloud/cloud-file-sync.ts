import type { LaunchError } from "#kit/launcher.ts";
import type { Redacted } from "effect";
import { Effect, FiberHandle, SubscriptionRef } from "effect";

import { failureFacts } from "@zotlit/shared/log-text";

import { CompanionCloud, credentialName } from "./cloud-api.ts";
import type { Flow, FlowEvent } from "./device-flow.ts";
import {
  initialFlow,
  nameToCheck,
  refreshedFlow,
  signIn,
  step,
} from "./device-flow.ts";
import {
  readFileSyncState,
  readPassword,
  stopCloudFileSync,
  turnOnFileSync,
  useCloudFileSync,
} from "./file-sync.ts";
import type { StorageUsage } from "./storage-usage.ts";
import { readStorageUsage } from "./storage-usage.ts";
import { ZoteroStorage } from "./zotero-storage.ts";

import { Dialogs } from "#kit/dialogs.ts";
import { ZoteroEnv } from "#kit/env.ts";
import { Launcher } from "#kit/launcher.ts";
import { ZoteroSync } from "#kit/zotero-sync.ts";
import { requireMessage } from "#lib/l10n.ts";

export const makeCloudFileSync = Effect.fnUntraced(function* (window: Window) {
  const cloud = yield* CompanionCloud;
  const dialogs = yield* Dialogs;
  const env = yield* ZoteroEnv;
  const launcher = yield* Launcher;
  const storage = yield* ZoteroStorage;
  const sync = yield* ZoteroSync;
  const initial = yield* readFileSyncState;
  const flow = yield* SubscriptionRef.make(initialFlow(initial));
  const usage = yield* SubscriptionRef.make<StorageUsage>({ _tag: "Reading" });
  const signingIn = yield* FiberHandle.make<void, never>();
  const readingUsage = yield* FiberHandle.make<void, never>();
  let made: Redacted.Redacted<string> | undefined;

  const move = (next: (flow: Flow) => Flow) =>
    SubscriptionRef.modifyEffect(
      flow,
      Effect.fnUntraced(function* (before) {
        const after = next(before);
        const name = nameToCheck(after);
        if (name !== nameToCheck(before)) yield* storage.saveNameToCheck(name);
        if (before._tag === "InUse" && after._tag !== "InUse") {
          yield* FiberHandle.clear(readingUsage);
          yield* SubscriptionRef.set(usage, { _tag: "Reading" });
        }
        return [after, after] as const;
      }),
    );
  const dispatch = (event: FlowEvent) =>
    move((current) => step(current, event));

  const act = <R>(
    action: string,
    effect: Effect.Effect<unknown, LaunchError, R>,
  ) => {
    const failed = (error: unknown) =>
      Effect.logError("file sync action failed").pipe(
        Effect.annotateLogs({ action, failure: failureFacts(error) }),
        Effect.andThen(dispatch({ _tag: "Failed", reason: "failed" })),
      );
    return effect.pipe(
      Effect.catch((error) => failed(error)),
      Effect.catchDefect((defect) => failed(defect)),
      Effect.asVoid,
    );
  };

  const readUsage = Effect.gen(function* () {
    const current = yield* SubscriptionRef.get(flow);
    if (current._tag !== "InUse") return;
    yield* FiberHandle.run(
      readingUsage,
      act(
        "read-usage",
        Effect.flatMap(readStorageUsage, (answer) =>
          SubscriptionRef.set(usage, answer),
        ),
      ),
    );
  });

  const confirmReplacing = Effect.fnUntraced(function* (server: string) {
    const [title, message, confirm, cancel] = yield* Effect.promise(() =>
      Promise.all([
        requireMessage("zotlit-pane-replace-title"),
        requireMessage("zotlit-pane-replace-message", { server }),
        requireMessage("zotlit-pane-replace-confirm"),
        requireMessage("zotlit-pane-sync-cancel"),
      ]),
    );
    return yield* dialogs.confirm(window, { title, message, confirm, cancel });
  });

  const nameOfThisComputer = Effect.gen(function* () {
    const host = yield* env.hostName;
    const text = yield* Effect.promise(() =>
      host
        ? requireMessage("zotlit-cloud-credential-name", { host })
        : requireMessage("zotlit-cloud-credential-name-fallback"),
    );
    return credentialName(text);
  });

  const confirmStop = Effect.fnUntraced(function* (name: string) {
    const [title, message, confirm, cancel] = yield* Effect.promise(() =>
      Promise.all([
        requireMessage("zotlit-pane-stop-title"),
        requireMessage("zotlit-pane-stop-message", { name }),
        requireMessage("zotlit-pane-stop-confirm"),
        requireMessage("zotlit-pane-sync-cancel"),
      ]),
    );
    return yield* dialogs.confirm(window, { title, message, confirm, cancel });
  });

  const start = Effect.gen(function* () {
    const state = yield* readFileSyncState;
    if (state._tag === "InUse" || state._tag === "AccountCheck") {
      yield* move(() => initialFlow(state));
      return;
    }
    const otherServer = state._tag === "OtherServer" ? state.server : undefined;
    let current = yield* dispatch({ _tag: "Start", otherServer });
    if (current._tag === "Confirm") {
      const confirmed = yield* confirmReplacing(current.server);
      current = yield* dispatch({ _tag: confirmed ? "Confirmed" : "Cancel" });
    }
    if (current._tag !== "Requesting") return;
    const name = yield* nameOfThisComputer;
    yield* signIn(
      {
        credentialName: name,
        openPage: launcher.open,
        keepLogin: Effect.fnUntraced(function* (login) {
          const used = yield* useCloudFileSync(cloud.line, login, name);
          if (used === "in-use") made = login.password;
          else
            yield* dispatch({
              _tag: "Failed",
              reason: "not-saved",
              credentialName: name,
            });
        }),
      },
      dispatch,
    );
    if ((yield* SubscriptionRef.get(flow))._tag !== "Writing") return;
    yield* sync.redrawPane(window);
    yield* dispatch({ _tag: "Written" });
    yield* sync.verify(window);
    yield* dispatch({ _tag: "Verified" });
    yield* readUsage;
  });

  const refresh = Effect.gen(function* () {
    const state = yield* readFileSyncState;
    yield* move((current) => refreshedFlow(current, state));
    yield* readUsage;
  });

  return {
    line: cloud.line,
    flow,
    usage,
    act,
    readUsage,
    checkStorage: Effect.andThen(
      SubscriptionRef.set(usage, { _tag: "Reading" }),
      readUsage,
    ),
    record: storage.record,
    password: Effect.gen(function* () {
      if (made) return made;
      const current = yield* storage.record;
      return current && (yield* readPassword(current.username));
    }),
    use: FiberHandle.run(signingIn, act("use", start), { onlyIfMissing: true }),
    cancel: Effect.gen(function* () {
      const current = yield* dispatch({ _tag: "Cancel" });
      if (current._tag === "Idle") yield* FiberHandle.clear(signingIn);
    }),
    accountChecked: dispatch({ _tag: "AccountChecked" }),
    refresh,
    turnOn: Effect.gen(function* () {
      yield* turnOnFileSync;
      yield* sync.redrawPane(window);
      yield* refresh;
    }),
    stop: Effect.gen(function* () {
      const record = yield* storage.record;
      if (!record || !(yield* confirmStop(record.credentialName))) return;
      yield* stopCloudFileSync;
      yield* sync.redrawPane(window);
      made = undefined;
      yield* dispatch({ _tag: "Stopped" });
    }),
  };
});
