// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Layer } from "effect";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { LegacyPortError, portCall } from "@zotlit/obsidian-kit/legacy-port.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { captureLogRecords } from "@zotlit/plugin-kernel/__fixtures__/log-capture.ts";
import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { explainWorkbenchOpen, templateWorkbenchAction } from "./actions.ts";

function recorder() {
  const notifier = testNotifier();
  return {
    notices: () => notifier.notices.map((notice) => notice.messages),
    layer: Layer.succeed(Notifier, notifier.service),
  };
}

it.effect("shows nothing when the action succeeds", () =>
  Effect.gen(function* () {
    const record = recorder();
    using logs = captureLogRecords("error");
    yield* templateWorkbenchAction("open-editor", Effect.void).pipe(
      Effect.provide(record.layer),
    );
    expect(record.notices()).toEqual([]);
    expect(logs.records).toEqual([]);
  }),
);

it.effect("logs a failed action under its operation and shows a notice", () =>
  Effect.gen(function* () {
    const record = recorder();
    using logs = captureLogRecords("error");
    yield* templateWorkbenchAction(
      "open-editor",
      Effect.fail(LegacyPortError.make({ step: "open", cause: "disk full" })),
    ).pipe(Effect.provide(record.layer));
    expect(record.notices()).toEqual([[m.notice_profile_action_failed()]]);
    expect(logs.records).toMatchObject([
      { properties: { operation: "open-editor" } },
    ]);
  }),
);

it.effect.each(["interrupt", "abort"] as const)(
  "releases an action stopped by %s without a notice or an error log",
  (reason) =>
    Effect.gen(function* () {
      const record = recorder();
      using logs = captureLogRecords("error");
      const entered = yield* Deferred.make<void>();
      const fiber = yield* templateWorkbenchAction(
        "unpack-partials",
        reason === "interrupt"
          ? Effect.andThen(Deferred.succeed(entered, undefined), Effect.never)
          : portCall("unpack", () => Promise.reject(new AbortError())),
      ).pipe(Effect.provide(record.layer), Effect.forkChild);
      if (reason === "interrupt") {
        yield* Deferred.await(entered);
        yield* Fiber.interrupt(fiber);
      }
      const exit = yield* Fiber.await(fiber);
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(record.notices()).toEqual([]);
      expect(logs.records).toEqual([]);
    }),
);

it.effect("explains what an open asks the reader to know", () =>
  Effect.gen(function* () {
    const record = recorder();
    yield* explainWorkbenchOpen({ unavailableNote: "Original" }).pipe(
      Effect.provide(record.layer),
    );
    yield* explainWorkbenchOpen({ unavailableNote: null }).pipe(
      Effect.provide(record.layer),
    );
    expect(record.notices()).toEqual([
      [m.template_workbench_update_unavailable({ name: "Original" })],
    ]);
  }),
);
