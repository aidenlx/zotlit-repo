import { it } from "@effect/vitest";
import { Effect, Exit, Fiber, Queue } from "effect";
import { expect, vi } from "vitest";

import { ParseFailed } from "./client.ts";

import {
  cancellableParse,
  makeParseHarness,
} from "#__fixtures__/citation-parse.ts";

it.effect(
  "rejects a parse with the domain error after the whole runtime is disposed",
  () =>
    Effect.gen(function* () {
      const { runtime, parser } = yield* makeParseHarness();
      yield* runtime.disposeEffect;
      const error = yield* Effect.flip(
        parser.parse({ path: "draft.md", generation: 1, text: "" }),
      );
      expect(error).toBeInstanceOf(ParseFailed);
    }),
);

it.effect(
  "aborts an in-flight parse through the native service without terminating the worker",
  () =>
    Effect.gen(function* () {
      const spawned = yield* Queue.make<
        EventTarget & {
          terminated: boolean;
        }
      >();
      const sent = yield* Queue.make<void>();
      vi.stubGlobal(
        "Worker",
        class extends EventTarget {
          terminated = false;

          constructor() {
            super();
            queueMicrotask(() => Queue.offerUnsafe(spawned, this));
          }

          postMessage() {
            Queue.offerUnsafe(sent, undefined);
          }

          terminate() {
            this.terminated = true;
          }
        },
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => vi.unstubAllGlobals()),
      );
      const { parser, layoutReady } = yield* makeParseHarness();
      layoutReady();
      const worker = yield* Queue.take(spawned);
      worker.dispatchEvent(new MessageEvent("message", { data: [0] }));
      const pending = yield* cancellableParse(parser, {
        path: "draft.md",
        generation: 1,
        text: "",
      });
      yield* Queue.take(sent);
      yield* Fiber.interrupt(pending);
      const exit = yield* Fiber.await(pending);
      expect(Exit.hasInterrupts(exit)).toBe(true);
      expect(worker.terminated).toBe(false);
    }),
);
