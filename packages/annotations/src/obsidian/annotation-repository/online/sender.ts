import type { SendableAnnotation } from "#core/unsent-annotation/answers.ts";
import type {
  Refusal,
  UnitFields,
  UnsentAnnotation,
} from "#core/unsent-annotation/model.ts";
import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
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
import type { SendCondition } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { retryDelayMs } from "@zotlit/shared/retry-delay";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { OnlineEditAccess } from "./service.ts";
import { refusalOf, UnsentAnnotations } from "./unsent-annotations.ts";
import type { ZoteroReply } from "./zotero-requests.ts";
import { makeZoteroRequests } from "./zotero-requests.ts";

import {
  departed,
  found,
  isSendable,
  missing,
  readRefused,
  refusedBy,
  saved,
  saveRequest,
} from "#core/unsent-annotation/answers.ts";
import { retried } from "#core/unsent-annotation/gestures.ts";
import { copyOf, nextStep } from "#core/unsent-annotation/model.ts";
import { lacksPermission } from "#obsidian/annotation-repository/capability.ts";

const UNCHANGED_BEFORE_SEND_MS = 1000;
/** The delays of Zotero's own client when Zotero names none. */
const DELAYS_MS = [30_000, 60_000, 300_000];

export interface ZoteroAccount {
  readonly userID: number;
  readonly webApi: WebApiAccess;
}

export class UnsentSender extends Context.Service<
  UnsentSender,
  {
    readonly condition: Stream.Stream<SendCondition>;
  }
>()("zotlit/annotation-repository/UnsentSender") {}

export interface UnsentSenderOptions {
  readonly access: OnlineEditAccess;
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

export const groupOf = ({ attachmentKey }: UnsentAnnotation) =>
  parseIndexedKey(attachmentKey)?.groupID ?? null;

const isAccessRefusal = (refusal: Refusal | null) =>
  refusal?.kind === "no-write-access" || refusal?.kind === "library-read-only";

const verdictOf = (
  capability: EditingCapability,
): Refusal | "send" | "wait" => {
  if (capability.kind === "writable") return "send";
  if (lacksPermission(capability)) return { kind: "no-write-access" };
  return capability.kind === "read-only" && !isProbing(capability)
    ? { kind: "library-read-only" }
    : "wait";
};

const makeSender = Effect.fnUntraced(function* ({
  access,
  account,
  wakes,
}: UnsentSenderOptions) {
  const unsent = yield* UnsentAnnotations;
  const http = yield* HttpClient.HttpClient;
  const signals = yield* Queue.sliding<void>(1);
  const signal = () => void Queue.offerUnsafe(signals, undefined);
  const condition = yield* SubscriptionRef.make<SendCondition>({
    kind: "ready",
  });

  const dueAt = new Map<string, number>();
  const unreadable = new Set<number | null>();
  const writable = new Set<number | null>();
  let heldUntil = 0;
  let failures = 0;

  yield* forkEach(
    unsent.changes,
    Effect.fnUntraced(function* ({ before, after }) {
      const { key } = (after ?? before)!;
      const step = after && nextStep(after);
      if (step === "save" || step === "delete")
        dueAt.set(
          key,
          (yield* Clock.currentTimeMillis) + UNCHANGED_BEFORE_SEND_MS,
        );
      if (!after) dueAt.delete(key);
      signal();
    }),
  );
  yield* forkEach(Stream.merge(wakes, access.changes), () =>
    Effect.gen(function* () {
      unreadable.clear();
      if ((yield* SubscriptionRef.get(condition)).kind === "offline")
        heldUntil = 0;
      signal();
    }),
  );

  const change = (
    { userID, key }: UnsentAnnotation,
    event: (record: SendableAnnotation) => UnsentAnnotation | null,
  ) =>
    unsent.change({ userID, key, replicaVersion: 0 }, (record) =>
      record && isSendable(record) ? event(record) : null,
    );

  const showReady = Effect.suspend(() =>
    Effect.flatMap(SubscriptionRef.get(condition), ({ kind }) =>
      kind === "ready"
        ? Effect.void
        : SubscriptionRef.set(condition, { kind: "ready" }),
    ),
  );
  const hold = Effect.fnUntraced(function* (
    kind: "offline" | "paused",
    delay: number,
  ) {
    const now = yield* DateTime.now;
    const until = DateTime.addDuration(now, delay);
    heldUntil = Math.max(heldUntil, DateTime.toEpochMillis(until));
    yield* SubscriptionRef.set(
      condition,
      kind === "offline" ? { kind } : { kind, until },
    );
  });
  const nextDelay = () =>
    retryDelayMs(DELAYS_MS[Math.min(failures++, DELAYS_MS.length - 1)]!);

  const learnedNewAccess = Effect.fnUntraced(function* (
    groupID: number | null,
  ) {
    const capability = yield* access.capabilityOf(groupID);
    if (isProbing(capability)) return false;
    if (capability.kind !== "writable") {
      writable.delete(groupID);
      return false;
    }
    const given = !writable.has(groupID);
    writable.add(groupID);
    return given;
  });

  const checkAccess = (groupID: number | null) =>
    Effect.andThen(access.check, learnedNewAccess(groupID));

  const retryForNewAccess = Effect.fnUntraced(function* (
    records: readonly UnsentAnnotation[],
  ) {
    for (const groupID of new Set(records.map((record) => groupOf(record)))) {
      if (!(yield* learnedNewAccess(groupID))) continue;
      for (const record of records)
        if (groupOf(record) === groupID && isAccessRefusal(refusalOf(record)))
          yield* change(record, retried);
    }
  });

  const nextRecord = Effect.fnUntraced(function* (
    records: readonly UnsentAnnotation[],
  ) {
    const now = yield* Clock.currentTimeMillis;
    const waits: number[] = [];
    for (const record of records) {
      const groupID = groupOf(record);
      if (nextStep(record) === null || unreadable.has(groupID)) continue;
      const capability = yield* access.capabilityOf(groupID);
      const verdict = verdictOf(capability);
      if (verdict === "wait") continue;
      const left = (dueAt.get(record.key) ?? 0) - now;
      if (left <= 0) return { record, verdict };
      waits.push(left);
    }
    return waits.length > 0 ? Math.min(...waits) : null;
  });

  const storeDeparture = Effect.fnUntraced(function* (
    record: UnsentAnnotation,
  ) {
    const left: { record: SendableAnnotation | null } = { record: null };
    yield* change(record, (held) => {
      const step = nextStep(held);
      if (step !== "save" && step !== "delete") return null;
      left.record = held;
      return departed(held);
    });
    return left.record;
  });

  const forbidden = Effect.fnUntraced(function* (
    record: UnsentAnnotation,
    { webApi }: ZoteroAccount,
    reading: boolean,
  ) {
    const groupID = groupOf(record);
    yield* checkAccess(groupID);
    const now = yield* account;
    if (!now || !Equal.equals(now.webApi.apiKey, webApi.apiKey)) return;
    const capability = yield* access.capabilityOf(groupID);
    const verdict = verdictOf(capability);
    const closed =
      typeof verdict === "object" && verdict.kind === "library-read-only";
    if (reading && !closed) {
      unreadable.add(groupID);
      return;
    }
    const refusal = closed ? verdict : ({ kind: "no-write-access" } as const);
    yield* change(record, (held) =>
      reading ? readRefused(held, refusal) : refusedBy(held, refusal),
    );
  });

  const send = Effect.fnUntraced(function* (
    record: UnsentAnnotation,
    current: ZoteroAccount,
  ) {
    const zotero = makeZoteroRequests(current.webApi, http);
    const reading = nextStep(record) === "read";
    let sent: UnitFields = {};
    let reply: ZoteroReply;
    if (reading) reply = yield* zotero.read(record);
    else {
      const left = yield* storeDeparture(record);
      if (!left) return;
      const { wish } = left;
      if (wish.kind === "save") {
        const request = saveRequest({ ...left, wish });
        sent = request.fields;
        reply = yield* zotero.save(left, request);
      } else reply = yield* zotero.remove(left, copyOf(left)!.version);
    }
    const { answer, pause } = reply;
    if (answer.kind === "offline") return yield* hold("offline", nextDelay());
    if (answer.kind === "busy")
      return yield* hold("paused", pause ?? nextDelay());
    if (answer.kind === "failed")
      dueAt.set(
        record.key,
        (yield* Clock.currentTimeMillis) + (pause ?? nextDelay()),
      );
    else failures = 0;
    if (pause) yield* hold("paused", pause);
    else yield* showReady;
    switch (answer.kind) {
      case "item":
        return yield* change(record, (held) =>
          reading ? found(held, answer.item) : saved(held, answer.item),
        );
      case "unchanged":
        return yield* change(record, (held) => {
          const copy = copyOf(held)!;
          return saved(held, {
            version: copy.version,
            trashed: false,
            fields: { ...copy.fields, ...sent },
          });
        });
      case "no-item":
        return yield* change(record, (held) =>
          missing(held, answer.libraryVersion),
        );
      case "refused":
        if (isAccessRefusal(answer.refusal))
          yield* checkAccess(groupOf(record));
        return yield* change(record, (held) => refusedBy(held, answer.refusal));
      case "forbidden":
        return yield* forbidden(record, current, reading);
      case "failed":
      case "other-version":
        return;
    }
  });

  const refuseUnsent = Effect.fnUntraced(function* (record: UnsentAnnotation) {
    yield* access.check;
    const capability = yield* access.capabilityOf(groupOf(record));
    const refusal = verdictOf(capability);
    if (typeof refusal === "string") return;
    yield* change(record, (held) =>
      refusedBy(departed(held) as SendableAnnotation, refusal),
    );
  });

  const workUntilWait = Effect.gen(function* () {
    const held = heldUntil - (yield* Clock.currentTimeMillis);
    if (held > 0) return held;
    const all = yield* unsent.records;
    const current = yield* account;
    if (!current)
      return all.some((record) => nextStep(record) !== null)
        ? DELAYS_MS[0]!
        : null;
    const records = all.filter(({ userID }) => userID === current.userID);
    yield* retryForNewAccess(records);
    const next = yield* nextRecord(records);
    if (next === null || typeof next === "number") {
      yield* showReady;
      return next;
    }
    const { record, verdict } = next;
    if (verdict === "send" || nextStep(record) === "read")
      yield* send(record, current);
    else yield* refuseUnsent(record);
    return 0;
  }).pipe(
    recover(
      (cause) => Effect.logError("The sender of annotations failed", cause),
      Effect.sync(() => nextDelay()),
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
  return UnsentSender.of({ condition: SubscriptionRef.changes(condition) });
});

const isProbing = (capability: EditingCapability) =>
  capability.kind === "read-only" && capability.reason === "probing";
