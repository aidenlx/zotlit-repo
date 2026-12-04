import { it } from "@effect/vitest";
import { Effect, Layer, Queue } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect } from "vitest";

import { TemplateMigration } from "@zotlit/notes/desktop/template/migration.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import {
  dismissWelcomeCommand,
  keepWelcomeCommand,
  makeConversionCommand,
} from "./atoms.ts";

import { makeWelcomeHost, whenAtom } from "#__fixtures__/welcome.ts";

it.effect("saves a banner request and folds its saved steps on dismissal", () =>
  Effect.gen(function* () {
    const host = yield* Effect.acquireDisposable(
      Effect.promise(() => makeWelcomeHost()),
    );
    const { registry } = host;
    const settings = yield* Effect.provideContext(PluginSettings, host.context);
    const releases = [
      registry.mount(keepWelcomeCommand),
      registry.mount(dismissWelcomeCommand),
    ];
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const release of releases) release();
      }),
    );
    registry.set(keepWelcomeCommand, {
      "welcome.dismissed": false,
      "welcome.requested": true,
      "welcome.steps-shown": true,
    });
    yield* whenAtom(
      registry,
      keepWelcomeCommand,
      (run) => !AsyncResult.isInitial(run) && !run.waiting,
    );
    expect((yield* settings.current)["welcome.requested"]).toBe(true);
    expect((yield* settings.current)["welcome.steps-shown"]).toBe(true);
    registry.set(dismissWelcomeCommand, undefined);
    yield* whenAtom(
      registry,
      dismissWelcomeCommand,
      (run) => !AsyncResult.isInitial(run) && !run.waiting,
    );
    expect((yield* settings.current)["welcome.dismissed"]).toBe(true);
    expect((yield* settings.current)["welcome.requested"]).toBe(false);
    expect((yield* settings.current)["welcome.steps-shown"]).toBe(false);
  }),
);

it.effect(
  "one leaf's conversion leaves another running and closes with its leaf, with no notice",
  () =>
    Effect.gen(function* () {
      const started = yield* Queue.unbounded<void>();
      const cancelled = yield* Queue.unbounded<void>();
      const notifier = testNotifier();
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeWelcomeHost({
            services: Layer.mergeAll(
              notifier.layer,
              Layer.mock(TemplateMigration, {
                convert: Effect.gen(function* () {
                  yield* Queue.offer(started, undefined);
                  return yield* Effect.never;
                }).pipe(Effect.ensuring(Queue.offer(cancelled, undefined))),
              }),
            ),
          }),
        ),
      );
      const first = makeConversionCommand();
      const second = makeConversionCommand();
      const stopFirst = host.registry.mount(first);
      const stopSecond = host.registry.mount(second);
      host.registry.set(first, { retry: false });
      host.registry.set(second, { retry: false });
      yield* Queue.takeN(started, 2);
      stopFirst();
      yield* Queue.take(cancelled);
      expect(host.registry.get(second).waiting).toBe(true);
      stopSecond();
      yield* Queue.take(cancelled);
      expect(Queue.sizeUnsafe(started)).toBe(0);
      expect(Queue.sizeUnsafe(cancelled)).toBe(0);
      expect(notifier.notices).toEqual([]);
    }),
);

it.effect.each([false, true])(
  "reports the conversion result once through Notifier (retry: %s)",
  (retry) =>
    Effect.gen(function* () {
      const notifier = testNotifier();
      const converted = {
        outcome: "converted" as const,
        document: null,
        trashed: [],
        pendingCleanup: [],
        kept: [],
        frontmatterFailures: [],
      };
      const host = yield* Effect.acquireDisposable(
        Effect.promise(() =>
          makeWelcomeHost({
            services: Layer.mergeAll(
              notifier.layer,
              Layer.mock(TemplateMigration, {
                convert: Effect.succeed(converted),
                retryCleanup: Effect.succeed(converted),
              }),
            ),
          }),
        ),
      );
      const command = makeConversionCommand();
      const stop = host.registry.mount(command);
      yield* Effect.addFinalizer(() => Effect.sync(stop));
      host.registry.set(command, { retry });
      yield* whenAtom(
        host.registry,
        command,
        (run) => !AsyncResult.isInitial(run) && !run.waiting,
      );
      const run = host.registry.get(command);
      expect(AsyncResult.isSuccess(run) && run.value).toEqual({
        retry,
        result: converted,
      });
      expect(notifier.notices.map((notice) => notice.messages)).toEqual([
        [m.notice_literature_note_template_conversion_success()],
      ]);
    }),
);
