import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { expect } from "vitest";

import { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";

import type { DialogRun } from "./dialogs.ts";
import { runDialog } from "./dialogs.ts";

/** A dialog that is saving: its own `close` waits for the save, and `teardown` does not. */
const savingDialog = Effect.gen(function* () {
  const answer = Promise.withResolvers<string>();
  const opened = yield* Deferred.make<DialogRun<never>>();
  const started = yield* Deferred.make<void>();
  const dialog = { isOpen: false };
  const pending = yield* runDialog<string, never>((run) => ({
    result: answer.promise,
    open() {
      dialog.isOpen = true;
      Deferred.doneUnsafe(opened, Effect.succeed(run));
    },
    close() {},
    teardown() {
      dialog.isOpen = false;
    },
  })).pipe(Effect.forkChild({ startImmediately: true }));
  const run = yield* Deferred.await(opened);
  const saved = run(
    Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
  ).catch((error: unknown) => error);
  yield* Deferred.await(started);
  return {
    dialog,
    pending,
    answer: answer.resolve,
    saved: Effect.promise(() => saved),
  };
});

it.effect("closes a dialog that saves when its Scope ends", () =>
  Effect.gen(function* () {
    const { dialog, pending, saved } = yield* savingDialog;
    yield* Fiber.interrupt(pending);
    expect(dialog.isOpen).toBe(false);
    const reason = yield* saved;
    expect(reason).toBeInstanceOf(AbortError);
  }),
);

it.effect("stops the work of a dialog that the user closes", () =>
  Effect.gen(function* () {
    const { pending, answer, saved } = yield* savingDialog;
    answer("closed");
    const result = yield* Fiber.join(pending);
    expect(result).toBe("closed");
    const reason = yield* saved;
    expect(reason).toBeInstanceOf(UserCancelled);
  }),
);
