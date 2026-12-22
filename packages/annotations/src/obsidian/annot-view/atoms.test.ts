import type { HistoryOutcome } from "#obsidian/annotation-repository/service.ts";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Atom from "effect/reactivity/Atom";

import { readsAnswering } from "@zotlit/zotero-reads/__fixtures__/reads.ts";

import {
  annotationWriteCommand,
  annotationHistoryCommand,
  makeTargetRead,
} from "./atoms.ts";

import { makeAnnotHost } from "#__fixtures__/annot-view/host.ts";
import {
  scopedStack,
  writable,
  zoteroHolding,
} from "#__fixtures__/annotation-repository.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { observeRead } from "#obsidian/annot-view/model.ts";
import { resolveLoadTarget } from "#obsidian/annot-view/resolve-target.ts";

function outcomeLog() {
  const outcomes: HistoryOutcome[] = [];
  const waiters: { count: number; reached: () => void }[] = [];
  return {
    outcomes,
    complete: (outcome: HistoryOutcome) => {
      outcomes.push(outcome);
      for (const waiter of waiters)
        if (outcomes.length >= waiter.count) waiter.reached();
    },
    reached: (count: number) =>
      Effect.promise(() => {
        const { promise, resolve } = Promise.withResolvers<void>();
        waiters.push({ count, reached: resolve });
        if (outcomes.length >= count) resolve();
        return promise;
      }),
  };
}

it.effect("interrupts an attachment read when its leaf closes", () =>
  Effect.gen(function* () {
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const host = yield* Effect.acquireDisposable(
      Effect.sync(() =>
        makeAnnotHost(layerUnreadViewServices, {
          reads: {
            reads: readsAnswering({
              AnnotViewAttachments: () =>
                Effect.promise((signal) => {
                  signal.addEventListener("abort", () => cancelled.resolve());
                  started.resolve();
                  return new Promise<never>(() => {});
                }),
            }),
          },
        }),
      ),
    );
    const target = resolveLoadTarget({
      mode: "pinned",
      pinnedItemKey: "ITEMAAAA",
      libraries: [],
    })!;
    const read = observeRead(
      host.registry,
      makeTargetRead(target, "active-tab"),
    );
    yield* Effect.promise(() => started.promise);
    read[Symbol.dispose]();
    yield* Effect.promise(() => cancelled.promise);
    const promise = yield* Effect.promise(() => read.promise);
    expect(promise).toBeNull();
  }),
);

it.effect(
  "runs writes from two cards at the same time and keeps both outcomes",
  () =>
    Effect.gen(function* () {
      const first = Promise.withResolvers<void>();
      const second = Promise.withResolvers<void>();
      const started: string[] = [];
      const host = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          makeAnnotHost(layerUnreadViewServices, {
            annotations: {
              patchColor: (key) =>
                Effect.promise((_signal) => {
                  started.push(key);
                  return (
                    key === "FIRSTAAA" ? first.promise : second.promise
                  ).then(() => ({ kind: "idle" as const }));
                }),
            },
          }),
        ),
      );
      const a = Promise.withResolvers<unknown>();
      const b = Promise.withResolvers<unknown>();
      host.registry.set(annotationWriteCommand, {
        kind: "color",
        keys: ["FIRSTAAA"],
        color: "#ffd400",
        complete: a.resolve,
      });
      host.registry.set(annotationWriteCommand, {
        kind: "color",
        keys: ["SECNDBBB"],
        color: "#ff6666",
        complete: b.resolve,
      });
      expect(started).toEqual(["FIRSTAAA", "SECNDBBB"]);
      second.resolve();
      const promise = yield* Effect.promise(() => b.promise);
      expect(promise).toEqual([{ kind: "idle" }]);
      first.resolve();
      const firstCompletion = yield* Effect.promise(() => a.promise);
      expect(firstCompletion).toEqual([{ kind: "idle" }]);
    }),
);

it.effect("finishes a submitted card write after the last leaf closes", () =>
  Effect.gen(function* () {
    const sent = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<void>();
    const expired = Promise.withResolvers<void>();
    const host = yield* Effect.acquireDisposable(
      Effect.sync(() =>
        makeAnnotHost(layerUnreadViewServices, {
          holdCommands: false,
          annotations: {
            patchColor: () =>
              Effect.promise((_signal) => {
                sent.resolve();
                return saved.promise.then(() => ({ kind: "idle" as const }));
              }),
          },
        }),
      ),
    );
    const release = host.registry.mount(annotationWriteCommand);
    const answer =
      Promise.withResolvers<
        readonly import("#obsidian/annotation-repository/service.ts").MutationState[]
      >();
    host.registry.set(annotationWriteCommand, {
      kind: "color",
      keys: ["FIRSTAAA"],
      color: "#ffd400",
      complete: answer.resolve,
    });
    yield* Effect.promise(() => sent.promise);
    release();
    const sentinel = Atom.make(null);
    host.registry.onNodeRemoved = (node) => {
      if (node.atom === sentinel) expired.resolve();
    };
    host.registry.get(sentinel);
    yield* Effect.promise(() => expired.promise);
    saved.resolve();
    const promise = yield* Effect.promise(() => answer.promise);
    expect(promise).toEqual([{ kind: "idle" }]);
  }),
);

it.effect(
  "ignores a second history press without losing the first undo's redo",
  () =>
    Effect.gen(function* () {
      const stack = yield* scopedStack;
      const zotero = zoteroHolding("PUPR5FG5");
      const sent = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      let hold = false;
      stack.defer(() => answer.resolve());
      const { service } = yield* Effect.promise(() =>
        writable(stack, {
          ...zotero.answers,
          write: async (request) => {
            if (hold) {
              sent.resolve();
              await answer.promise;
            }
            return zotero.answers.write(request);
          },
        }),
      );
      yield* service.openHistory("RGRPDF24");
      yield* service.patchColor("PUPR5FG5", "#ff6666");
      hold = true;
      const host = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          makeAnnotHost(layerUnreadViewServices, { annotations: service }),
        ),
      );
      const command = annotationHistoryCommand;
      const release = host.registry.mount(command);
      yield* Effect.addFinalizer(() => Effect.sync(release));
      const { outcomes, complete, reached } = outcomeLog();
      const request = {
        key: "RGRPDF24",
        direction: "undo" as const,
        complete,
      };
      host.registry.set(command, request);
      yield* Effect.promise(() => sent.promise);
      host.registry.set(command, request);
      yield* reached(1);
      expect(outcomes).toEqual([{ kind: "idle" }]);
      answer.resolve();
      yield* reached(2);
      expect(outcomes).toHaveLength(2);
      expect(outcomes[1]).toEqual({
        kind: "stepped",
        annotationKey: "PUPR5FG5",
      });
      const canRedo = yield* service.canRedo("RGRPDF24");
      expect(canRedo).toBe(true);
      expect(zotero.held?.color).toBe("#2ea8e5");
    }),
);

it.effect(
  "runs history steps for different attachments in one Query layout",
  () =>
    Effect.gen(function* () {
      const answers = [
        Promise.withResolvers<void>(),
        Promise.withResolvers<void>(),
      ];
      const started: string[] = [];
      const cancelled: string[] = [];
      const host = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          makeAnnotHost(layerUnreadViewServices, {
            annotations: {
              undo: (key) =>
                Effect.promise((signal) => {
                  const index = started.push(key) - 1;
                  signal.addEventListener("abort", () => cancelled.push(key));
                  return answers[index]!.promise.then(() => ({
                    kind: "stepped" as const,
                    annotationKey: key,
                  }));
                }),
            },
          }),
        ),
      );
      const command = annotationHistoryCommand;
      const release = host.registry.mount(command);
      yield* Effect.addFinalizer(() => Effect.sync(release));
      const { outcomes, complete, reached } = outcomeLog();
      for (const key of ["PDFAAAAA", "PDFBBBBB"])
        host.registry.set(command, {
          key,
          direction: "undo",
          complete,
        });
      expect(started).toEqual(["PDFAAAAA", "PDFBBBBB"]);
      expect(cancelled).toEqual([]);
      for (const answer of answers) answer.resolve();
      yield* reached(2);
      expect(outcomes).toHaveLength(2);
    }),
);

it.effect(
  "keeps history after the last layout closes and interrupts it on plugin unload",
  () =>
    Effect.gen(function* () {
      const answer = Promise.withResolvers<void>();
      const expired = Promise.withResolvers<void>();
      const redoCancelled = Promise.withResolvers<void>();
      let cancelled = 0;
      const host = yield* Effect.acquireDisposable(
        Effect.sync(() =>
          makeAnnotHost(layerUnreadViewServices, {
            annotations: {
              undo: () =>
                Effect.promise((signal) => {
                  signal.addEventListener("abort", () => {
                    cancelled++;
                  });
                  return answer.promise.then(() => ({
                    kind: "stepped" as const,
                    annotationKey: "ANNOTAAA",
                  }));
                }),
              redo: () =>
                Effect.promise((signal) => {
                  signal.addEventListener("abort", () => {
                    cancelled++;
                    redoCancelled.resolve();
                  });
                  return new Promise<never>(() => {});
                }),
            },
          }),
        ),
      );
      const command = annotationHistoryCommand;
      const release = host.registry.mount(command);
      const { outcomes, complete, reached } = outcomeLog();
      host.registry.set(command, {
        key: "PDFAAAAA",
        direction: "undo",
        complete,
      });
      release();
      const sentinel = Atom.make(null);
      host.registry.onNodeRemoved = (node) => {
        if (node.atom === sentinel) expired.resolve();
      };
      host.registry.get(sentinel);
      yield* Effect.promise(() => expired.promise);
      expect(cancelled).toBe(0);
      answer.resolve();
      yield* reached(1);
      expect(outcomes).toHaveLength(1);
      host.registry.set(command, {
        key: "PDFAAAAA",
        direction: "redo",
        complete,
      });
      host.registry.dispose();
      yield* Effect.promise(() => redoCancelled.promise);
      expect(cancelled).toBe(1);
      expect(outcomes).toEqual([
        { kind: "stepped", annotationKey: "ANNOTAAA" },
      ]);
    }),
);
