import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { expect } from "vitest";

import {
  noticeContentOf,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { RecordedNotice } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import type { NoticeAction } from "@zotlit/obsidian-kit/notice.ts";
// @vitest-environment happy-dom
import { testEvent } from "@zotlit/plugin-kernel/__fixtures__/event-stream.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import type {
  LocalApiFailure,
  LocalApiResult,
} from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";

import type { EditingCapability } from "./capability.ts";
import { CapabilityNotices, layerCapabilityNotices } from "./notices.ts";
import { AnnotationRepository } from "./service.ts";
import type { MutationState } from "./write.ts";
import { IDLE } from "./write.ts";
const CLOSED: EditingCapability = {
  kind: "read-only",
  reason: "zotero-unavailable",
};

function actionOf(notice: RecordedNotice): NoticeAction | null {
  return noticeContentOf(notice.messages[0]).actions?.[0] ?? null;
}

function drawn(notice: RecordedNotice) {
  return {
    title: noticeContentOf(notice.messages[0]).title,
    action: actionOf(notice)?.label ?? null,
    duration: notice.duration,
  };
}

function press(notice: RecordedNotice): void {
  actionOf(notice)!.run();
}

function seam(
  options: {
    authorize?: Effect.Effect<LocalApiResult<void>>;
    probe?: Effect.Effect<void>;
    cardShown?: boolean;
  } = {},
) {
  return Effect.gen(function* () {
    const ran: string[] = [];
    let capability: EditingCapability = CLOSED;
    let mutation: MutationState = IDLE;
    const events = {
      capabilityChanges: testEvent<void>(),
      annotationChanged: testEvent<string>(),
      writeConflicts: testEvent<{
        annotationKey: string;
        attachmentKey: string;
      }>(),
      writeRefusals: testEvent<{ failure: LocalApiFailure; library: string }>(),
      serverChanges: testEvent<string>(),
      writeRefusalsRetired: testEvent<void>(),
    };
    const notifier = testNotifier();
    const context = yield* Layer.build(
      layerCapabilityNotices({
        openEditingSettings: () => ran.push("open"),
        cardShown: () => options.cardShown ?? false,
        revealAnnotation: (annotationKey) =>
          ran.push(`reveal ${annotationKey}`),
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            notifier.layer,
            Layer.mock(AnnotationRepository, {
              capabilityFor: () => Effect.sync(() => capability),
              mutationFor: () => Effect.sync(() => mutation),
              probe: options.probe ?? Effect.void,
              capabilityChanges: events.capabilityChanges.stream,
              annotationChanged: events.annotationChanged.stream,
              writeConflicts: events.writeConflicts.stream,
            }),
            Layer.mock(ZoteroLocalApi, {
              authorize:
                options.authorize ?? Effect.succeed({ value: undefined }),
              writeRefusals: events.writeRefusals.stream,
              serverChanges: events.serverChanges.stream,
              writeRefusalsRetired: events.writeRefusalsRetired.stream,
            }),
          ),
        ),
      ),
    );
    return {
      notices: Context.get(context, CapabilityNotices),
      notifier,
      ran,
      events,
      shown: () => notifier.notices.map(drawn),
      titles: () => notifier.notices.map((notice) => drawn(notice).title),
      setCapability: (next: EditingCapability) => {
        capability = next;
      },
      setMutation: (next: MutationState) => {
        mutation = next;
      },
    };
  });
}

it.effect("re-checks Zotero before it opens the editing settings row", () =>
  Effect.gen(function* () {
    const ran: string[] = [];
    const answer = yield* Deferred.make<void>();
    const { notices, ran: opened } = yield* seam({
      probe: Effect.sync(() => ran.push("probe")).pipe(
        Effect.andThen(Deferred.await(answer)),
      ),
    });

    const gesture = yield* Effect.forkChild(notices.showEditingCapability, {
      startImmediately: true,
    });
    expect(ran).toEqual(["probe"]);
    expect(opened).toEqual([]);

    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(gesture);
    expect(opened).toEqual(["open"]);
  }).pipe(Effect.scoped),
);

function answering(...answers: LocalApiResult<void>[]) {
  const asked = { count: 0 };
  return Effect.map(
    seam({
      authorize: Effect.sync(() => {
        asked.count += 1;
        return answers.shift() ?? { value: undefined };
      }),
    }),
    (built) => ({ ...built, asked }),
  );
}

it.effect(
  "says to choose Always Allow after Allow, and asks again only from its button",
  () =>
    Effect.gen(function* () {
      const { notices, notifier, shown, asked } = yield* answering(
        { failure: { kind: "not-remembered" } },
        { value: undefined },
      );

      yield* notices.allowEditing;
      expect(shown()).toHaveLength(1);
      expect(asked.count).toBe(1);

      press(notifier.notices[0]!);
      expect(notifier.notices).toHaveLength(2);
      expect(notifier.notices[0]!.hidden).toBe(true);
      expect(asked.count).toBe(2);
    }).pipe(Effect.scoped),
);
