import type { CredentialStore } from "#kit/credential-store.ts";
import type { LaunchError } from "#kit/launcher.ts";
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import type { ZoteroSync } from "#kit/zotero-sync.ts";
import type { CloudActions } from "#prefs/pane/cloud-section.tsx";
import type { Redacted } from "effect";
import { Effect, FiberSet, Stream, SubscriptionRef } from "effect";
import { render } from "preact";

import { lineOrigins } from "@zotlit/cloud-contract/lines";

import type { CompanionCloud } from "./cloud-api.ts";
import { makeCloudFileSync } from "./cloud-file-sync.ts";
import { lineAddress } from "./file-sync.ts";
import type { CloudAction } from "./pane-view.ts";
import { cloudView } from "./pane-view.ts";
import { phoneValues } from "./phone-values.ts";
import type { ZoteroStorage } from "./zotero-storage.ts";

import { Clipboard } from "#kit/clipboard.ts";
import { Launcher } from "#kit/launcher.ts";
import { ZoteroNotifier } from "#kit/notifier.ts";
import { CloudSection } from "#prefs/pane/cloud-section.tsx";
import { mountOf } from "#prefs/pane/mount.ts";

type CloudServices =
  | Clipboard
  | CompanionCloud
  | CredentialStore
  | ZoteroStorage
  | ZoteroSync;

export const attachCloud = Effect.fnUntraced(function* (pane: PrefsPane) {
  const { root, window } = pane;
  const mount = mountOf(pane, "zotlit-pane-cloud");
  const clipboard = yield* Clipboard;
  const launcher = yield* Launcher;
  const notifier = yield* ZoteroNotifier;
  const fileSync = yield* makeCloudFileSync(window);
  const run = yield* FiberSet.makeRuntime<CloudServices>();
  const { accountOrigin, filesUrl, pricingUrl } = lineOrigins(fileSync.line);
  const computer = yield* SubscriptionRef.make("");
  const password = yield* SubscriptionRef.make<
    Redacted.Redacted<string> | undefined
  >(undefined);

  const effects: Readonly<
    Record<CloudAction, Effect.Effect<unknown, LaunchError, CloudServices>>
  > = {
    account: launcher.open(`${accountOrigin}/account`),
    cancel: fileSync.cancel,
    "check-storage": fileSync.checkStorage,
    files: launcher.open(filesUrl),
    "open-page": Effect.flatMap(SubscriptionRef.get(fileSync.flow), (flow) =>
      flow._tag === "Code" ? launcher.open(flow.page) : Effect.void,
    ),
    plans: launcher.open(pricingUrl),
    "retry-after-check": Effect.andThen(fileSync.accountChecked, fileSync.use),
    "set-up": fileSync.use,
    stop: fileSync.stop,
  };
  const actions: CloudActions = {
    act: (action) => {
      run(fileSync.act(action, effects[action]));
    },
    copy: (value) => {
      run(fileSync.act("copy", clipboard.copy(value)));
    },
    showPassword: (show) => {
      run(
        Effect.flatMap(show ? fileSync.password : Effect.undefined, (value) =>
          SubscriptionRef.set(password, value),
        ),
      );
    },
  };

  const draw = Effect.gen(function* () {
    const record = yield* fileSync.record;
    const shown = yield* SubscriptionRef.get(password);
    const flow = yield* SubscriptionRef.get(fileSync.flow);
    const usage = yield* SubscriptionRef.get(fileSync.usage);
    const name = yield* SubscriptionRef.get(computer);
    render(
      <CloudSection
        view={cloudView(flow, usage, name)}
        phoneValues={
          record
            ? phoneValues({
                address: lineAddress(record.line),
                username: record.username,
                password: shown,
              })
            : []
        }
        actions={actions}
      />,
      mount,
    );
  });

  yield* Effect.acquireRelease(draw, () =>
    Effect.sync(() => render(null, mount)),
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const refresh = () => {
        run(fileSync.act("refresh", fileSync.refresh));
      };
      root.addEventListener("showing", refresh);
      return refresh;
    }),
    (refresh) =>
      Effect.sync(() => root.removeEventListener("showing", refresh)),
  );
  yield* notifier.observe(["sync"], "zotlit-cloud-usage", (event) => {
    if (event === "finish") run(fileSync.readUsage);
  });
  yield* fileSync.nameOfThisComputer.pipe(
    Effect.flatMap((name) => SubscriptionRef.set(computer, name)),
    Effect.forkScoped,
  );
  yield* SubscriptionRef.changes(fileSync.flow).pipe(
    Stream.filter((flow) => flow._tag !== "InUse"),
    Stream.runForEach(() => SubscriptionRef.set(password, undefined)),
    Effect.forkScoped,
  );
  yield* Stream.mergeAll<unknown, never, never>(
    [
      SubscriptionRef.changes(fileSync.flow),
      SubscriptionRef.changes(fileSync.usage),
      SubscriptionRef.changes(computer),
      SubscriptionRef.changes(password),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Stream.runForEach(() => draw),
    Effect.forkScoped,
  );
});
