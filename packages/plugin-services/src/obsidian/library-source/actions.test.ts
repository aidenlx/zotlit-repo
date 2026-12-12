import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { describe } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { WebSyncProblem } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import { layerLibrarySourceActions } from "./actions.ts";
import type { LibrarySourceView } from "./status.ts";
import { formatSyncTime, statusText, viewOf } from "./status.ts";
import { LibrarySource } from "./tag.ts";

const idleAfter = (problem: WebSyncProblem | null = null): LibrarySourceView =>
  viewOf({
    selected: "web-api",
    status: {
      kind: "running",
      sync: {
        state: "ready",
        syncing: false,
        syncId: null,
        waitingForReaders: false,
        problem,
        progress: null,
        zoteroLocale: "en-US",
        unconsentedUserID: null,
        libraries: [],
      },
      account: null,
      serverSchemaVersion: null,
    },
    replace: null,
    removal: false,
  });

const setup = Effect.fn("setup")(function* (
  syncNow: LibrarySource["Service"]["syncNow"],
  after: LibrarySourceView = idleAfter(),
) {
  const host = testPluginHost();
  const notifier = testNotifier();
  const ref = yield* SubscriptionRef.make(idleAfter());
  yield* Layer.build(
    layerLibrarySourceActions.pipe(
      Layer.provide([
        notifier.layer,
        host.layer,
        Layer.mock(LibrarySource)({
          active: "web-api",
          reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
          kinds: ["file", "web-api"],
          syncNow: Effect.ensuring(
            syncNow,
            SubscriptionRef.set(ref, { ...after }),
          ),
          view: SubscriptionRef.get(ref),
        }),
      ]),
    ),
  );
  const run = Effect.forkChild(
    Effect.promise(async () => {
      await host.commands.get("sync-online-library")!.callback!();
    }),
    { startImmediately: true },
  );
  return { notices: notifier.notices, run };
});

describe("the command that syncs the online library", () => {
  it.effect(
    "leaves the progress of a long sync to the sync notice and reports only its outcome",
    () =>
      Effect.gen(function* () {
        const { notices, run } = yield* setup(Effect.sleep("5 seconds"));
        const running = yield* run;
        yield* TestClock.adjust("5 seconds");
        yield* Fiber.join(running);
        expect(
          notices.flatMap((notice) =>
            notice.messages.map((message) => noticeText(message)),
          ),
        ).toEqual([m.notice_online_synced()]);
      }).pipe(Effect.scoped),
  );

  it.effect("reports nothing for a sync that the user stopped", () =>
    Effect.gen(function* () {
      const { notices, run } = yield* setup(Effect.fail(UserCancelled.make()));
      const runResult = yield* run;
      yield* Fiber.join(runResult);
      yield* TestClock.adjust("5 seconds");
      expect(notices).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "reports the words of the status for a sync that ends with a network problem",
    () =>
      Effect.gen(function* () {
        const after = idleAfter({ _tag: "network", message: "" });
        const { notices, run } = yield* setup(Effect.void, after);
        const running = yield* run;
        yield* Fiber.join(running);
        expect(
          notices.flatMap((notice) =>
            notice.messages.map((message) => noticeText(message)),
          ),
        ).toEqual([statusText(after.status, formatSyncTime)]);
      }).pipe(Effect.scoped),
  );
});
