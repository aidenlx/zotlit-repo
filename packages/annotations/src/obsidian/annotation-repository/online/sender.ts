import type { Exchange } from "#core/unsent-annotation/answers.ts";
import type {
  SenderState,
  Todo,
  Where,
} from "#core/unsent-annotation/delivery.ts";
import type { UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import {
  Clock,
  Context,
  DateTime,
  Effect,
  Equal,
  Layer,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpClient } from "effect/http";

import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import type { WebApiAccess } from "@zotlit/plugin-services/core/attachment-file/zotero-storage.ts";
import type { AccessAnswer } from "@zotlit/plugin-services/core/library-source/access.ts";
import type { SendCondition } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import { UnsentAnnotations } from "./unsent-annotations.ts";
import { makeZoteroRequests } from "./zotero-requests.ts";

import {
  answeredBy,
  departed,
  isSendable,
  saveRequest,
} from "#core/unsent-annotation/answers.ts";
import {
  checked,
  learned,
  nextTodo,
  senderStart,
  told,
  touched,
  woken,
} from "#core/unsent-annotation/delivery.ts";
import { copyOf, nextStep } from "#core/unsent-annotation/model.ts";

/** Nothing tells when ZotLit can read the key again, or store on the disk. */
const LOOK_AGAIN_MS = 30_000;

export interface ZoteroAccount {
  readonly userID: number;
  readonly webApi: WebApiAccess;
}

export class UnsentSender extends Context.Service<
  UnsentSender,
  {
    readonly state: Effect.Effect<SenderState>;
    /** Gives the present state first. */
    readonly changes: Stream.Stream<SenderState>;
    /** Call this at a change by the user, also when the record stays as it is. */
    touched(...records: Where[]): Effect.Effect<void>;
    readonly condition: Stream.Stream<SendCondition>;
  }
>()("zotlit/annotation-repository/UnsentSender") {}

export interface UnsentSenderOptions {
  readonly answers: Stream.Stream<AccessAnswer>;
  readonly check: Effect.Effect<AccessAnswer | null>;
  readonly account: Effect.Effect<ZoteroAccount | null>;
  readonly wakes: Stream.Stream<unknown>;
}

export const layerUnsentSender = (
  options: UnsentSenderOptions,
): Layer.Layer<
  UnsentSender,
  never,
  UnsentAnnotations | HttpClient.HttpClient
> =>
  Layer.effect(
    UnsentSender,
    makeSender(options).pipe(withLogCategory("annotation-repository")),
  );

const conditionOf = ({ line }: SenderState): SendCondition => {
  if (!line) return { kind: "ready" };
  return line.why === "offline"
    ? { kind: "offline" }
    : { kind: "paused", until: DateTime.makeUnsafe(line.until) };
};

const makeSender = Effect.fnUntraced(function* ({
  answers,
  check,
  account,
  wakes,
}: UnsentSenderOptions) {
  const unsent = yield* UnsentAnnotations;
  const http = yield* HttpClient.HttpClient;
  const signals = yield* Queue.sliding<void>(1);
  const signal = Effect.sync(() => void Queue.offerUnsafe(signals, undefined));
  const state = yield* SubscriptionRef.make(
    senderStart({ access: { kind: "unknown" }, serial: 0, era: 0 }),
  );
  const update = (next: (sender: SenderState, now: number) => SenderState) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      SubscriptionRef.update(state, (sender) => next(sender, now)),
    );

  yield* forkEach(unsent.changes, () => signal);
  yield* forkEach(wakes, () => Effect.andThen(update(woken), signal));
  yield* forkEach(answers, (answer) =>
    Effect.andThen(
      update((sender) =>
        Equal.equals(sender.answer, answer) ? sender : told(sender, answer),
      ),
      signal,
    ),
  );

  const change = (
    { userID, key }: UnsentAnnotation,
    event: (record: UnsentAnnotation) => UnsentAnnotation | null,
  ) =>
    unsent.change({ userID, key, replicaVersion: 0 }, (record) =>
      record ? event(record) : null,
    );

  const request = Effect.fnUntraced(function* (
    { step, record }: Extract<Todo, { kind: "request" }>,
    { webApi }: ZoteroAccount,
  ) {
    const zotero = makeZoteroRequests(webApi, http);
    const { answer: before } = yield* SubscriptionRef.get(state);
    let exchange: Exchange;
    let pauseMs: number | null;
    if (step === "read") {
      const reply = yield* zotero.read(record);
      exchange = { step, answer: reply.answer };
      ({ pauseMs } = reply);
    } else {
      const made = yield* change(record, (held) =>
        isSendable(held) && nextStep(held) === step ? departed(held) : null,
      );
      if (!made?.before) return;
      const left = made.before;
      const { wish } = left;
      const reply = yield* wish.kind === "save"
        ? zotero.save(left, saveRequest({ ...left, wish }))
        : zotero.remove(left, copyOf(left)!.version);
      exchange = { step, answer: reply.answer };
      ({ pauseMs } = reply);
    }
    yield* change(record, (held) => answeredBy(held, exchange));
    yield* update((sender, now) =>
      learned(
        sender,
        { ...exchange, record, under: before.serial },
        { now, pauseMs },
      ),
    );
  });

  const workUntilWait = Effect.gen(function* () {
    const all = yield* unsent.records;
    const current = yield* account;
    if (!current)
      return all.some((record) => nextStep(record) !== null)
        ? LOOK_AGAIN_MS
        : null;
    const now = yield* Clock.currentTimeMillis;
    const records = all.filter(({ userID }) => userID === current.userID);
    const present = yield* SubscriptionRef.get(state);
    const todo = nextTodo(records, present, now);
    if (todo.kind === "wait") {
      if (present.line && present.line.until <= now)
        yield* update((sender) => ({ ...sender, line: null }));
      return todo.until === null ? null : todo.until - now;
    }
    if (todo.kind === "request") yield* request(todo, current);
    else {
      const answer = yield* check;
      yield* update((sender, at) =>
        checked(
          sender,
          { record: todo.record, answer },
          { now: at, pauseMs: null },
        ),
      );
    }
    return 0;
  }).pipe(
    recover(
      (cause) => Effect.logError("The sender of annotations failed", cause),
      Effect.succeed(LOOK_AGAIN_MS),
    ),
  );

  yield* Effect.ignore(unsent.loaded).pipe(
    Effect.andThen(
      Effect.forever(
        Effect.gen(function* () {
          const wait = yield* workUntilWait;
          if (wait === 0) return;
          const signalled = Queue.take(signals);
          yield* wait === null
            ? signalled
            : Effect.timeoutOption(signalled, wait);
        }),
      ),
    ),
    Effect.forkScoped,
  );
  const changes = SubscriptionRef.changes(state);
  return UnsentSender.of({
    state: SubscriptionRef.get(state),
    changes,
    touched: Effect.fnUntraced(function* (...records) {
      yield* update((sender, now) =>
        records.reduce((state, record) => touched(state, record, now), sender),
      );
      yield* signal;
    }),
    condition: Stream.map(changes, (sender) => conditionOf(sender)).pipe(
      Stream.changes,
    ),
  });
});
