import type { Cause } from "effect";
import { Effect } from "effect";

type Operation<A, R> = Effect.Effect<A, unknown, R>;

export function restoreDefaultDocument<R1, R2, R3, R4, R5>(options: {
  readonly confirm: Operation<boolean, R1>;
  readonly save: Operation<unknown, R2>;
  readonly beginDraft: () => void;
  readonly openDraft: Operation<unknown, R3>;
  readonly restore: Operation<unknown, R4>;
  readonly source: Operation<string, R5>;
  readonly applySource: (source: string) => void;
}): Operation<void, R1 | R2 | R3 | R4 | R5> {
  return Effect.gen(function* () {
    if (!(yield* options.confirm)) return;
    yield* options.save;
    options.beginDraft();
    yield* options.openDraft;
    yield* options.restore;
    options.applySource(yield* options.source);
  });
}

export function unpackBundledPartials<B, P, O, R1, R2, R3>(options: {
  readonly readOnly: boolean;
  readonly bundled: readonly B[];
  readonly plan: (bundled: readonly B[]) => Operation<readonly P[], R1>;
  readonly unpack: (plan: readonly P[]) => Operation<O, R2>;
  readonly dropped: (outcome: O) => readonly string[];
  readonly drop: (names: readonly string[]) => void;
  readonly notices: (outcome: O) => readonly string[];
  readonly notify: (message: string) => Operation<unknown, R3>;
}): Operation<void, R1 | R2 | R3> {
  return Effect.gen(function* () {
    if (options.readOnly || options.bundled.length === 0) return;
    const outcome = yield* options.unpack(yield* options.plan(options.bundled));
    options.drop(options.dropped(outcome));
    for (const message of options.notices(outcome))
      yield* options.notify(message);
  });
}

export function refreshCitationStyles<A, R1, R2>(options: {
  readonly read: Operation<readonly A[], R1>;
  readonly available: (styles: readonly A[]) => void;
  readonly unavailable: () => void;
  readonly report: (
    cause: Cause.Cause<unknown>,
  ) => Effect.Effect<unknown, never, R2>;
}): Effect.Effect<void, never, R1 | R2> {
  return Effect.matchCauseEffect(options.read, {
    onFailure: (cause) =>
      Effect.andThen(options.report(cause), Effect.sync(options.unavailable)),
    onSuccess: (styles) => Effect.sync(() => options.available(styles)),
  });
}
