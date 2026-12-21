import { it } from "@effect/vitest";
import { Effect, Exit, Layer, PubSub, Queue, Scope, Stream } from "effect";
import { expect } from "vitest";

import {
  layerSignalling,
  testNotifier,
} from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";

import { layerNoteFeatureNotices } from "./notices.ts";
import { NoteFeature } from "./service.ts";
import type { NoteFeatureEvent } from "./types.ts";

const register = Effect.fn("test.register")(function* (scope: Scope.Scope) {
  const changes = yield* PubSub.unbounded<NoteFeatureEvent>();
  const shown = yield* Queue.unbounded<void>();
  const notifier = testNotifier();
  yield* Layer.buildWithScope(
    layerNoteFeatureNotices.pipe(
      Layer.provide(
        Layer.mock(NoteFeature, { changes: Stream.fromPubSub(changes) }),
      ),
      Layer.provide(layerSignalling(notifier.service, shown)),
    ),
    scope,
  );
  return { changes, shown, notices: notifier.notices };
});

it.effect("shows the excerpt image summary", () =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const { changes, shown, notices } = yield* register(scope);
    const summary = { zotero: 2, unchecked: 1, unavailable: 0 };

    yield* PubSub.publish(changes, {
      _tag: "excerpt-images-reported",
      payload: summary,
    });
    yield* Queue.take(shown);

    expect(notices).toHaveLength(1);
  }),
);

it.effect("names the fields a note write skipped", () =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope;
    const { changes, shown, notices } = yield* register(scope);

    yield* PubSub.publish(changes, {
      _tag: "frontmatter-eval-failed",
      payload: { itemKey: "ABCD2345", fields: ["title", "year"] },
    });
    yield* Queue.take(shown);

    expect(notices).toHaveLength(1);
  }),
);

it.effect("shows nothing for a change published after the Scope closes", () =>
  Effect.gen(function* () {
    const scope = yield* Scope.make();
    const { changes, notices } = yield* register(scope);

    yield* Scope.close(scope, Exit.void);
    yield* PubSub.publish(changes, {
      _tag: "frontmatter-eval-failed",
      payload: { itemKey: "ABCD2345", fields: ["title"] },
    });

    expect(notices).toEqual([]);
  }),
);
