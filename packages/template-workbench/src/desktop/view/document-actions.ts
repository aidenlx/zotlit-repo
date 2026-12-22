import type { Cause } from "effect";
import { Effect } from "effect";

export function restoreDefaultDocument<
  E1,
  E2,
  E3,
  E4,
  E5,
  E6,
  R1,
  R2,
  R3,
  R4,
  R5,
  R6,
>(options: {
  readonly confirm: Effect.Effect<boolean, E1, R1>;
  readonly save: Effect.Effect<unknown, E2, R2>;
  readonly beginDraft: () => void;
  readonly openDraft: Effect.Effect<unknown, E3, R3>;
  readonly restore: Effect.Effect<unknown, E4, R4>;
  readonly reopen: Effect.Effect<unknown, E6, R6>;
  readonly source: Effect.Effect<string, E5, R5>;
  readonly applySource: (source: string) => void;
}): Effect.Effect<void, E1 | E2 | E3 | E4 | E5, R1 | R2 | R3 | R4 | R5 | R6> {
  return Effect.gen(function* () {
    if (!(yield* options.confirm)) return;
    yield* options.save;
    options.beginDraft();
    yield* options.openDraft;
    yield* options.restore.pipe(
      Effect.tapError(() => Effect.ignore(options.reopen)),
    );
    const source = yield* options.source;
    options.applySource(source);
  });
}

export function unpackBundledPartials<
  B,
  P,
  O,
  E1,
  E2,
  E3,
  R1,
  R2,
  R3,
>(options: {
  readonly readOnly: boolean;
  readonly bundled: readonly B[];
  readonly plan: (bundled: readonly B[]) => Effect.Effect<readonly P[], E1, R1>;
  readonly unpack: (plan: readonly P[]) => Effect.Effect<O, E2, R2>;
  readonly dropped: (outcome: O) => readonly string[];
  readonly drop: (names: readonly string[]) => void;
  readonly notices: (outcome: O) => readonly string[];
  readonly notify: (message: string) => Effect.Effect<unknown, E3, R3>;
}): Effect.Effect<void, E1 | E2 | E3, R1 | R2 | R3> {
  return Effect.gen(function* () {
    if (options.readOnly || options.bundled.length === 0) return;
    const plan = yield* options.plan(options.bundled);
    const outcome = yield* options.unpack(plan);
    options.drop(options.dropped(outcome));
    for (const message of options.notices(outcome))
      yield* options.notify(message);
  });
}

export function refreshCitationStyles<A, E, R1, R2>(options: {
  readonly read: Effect.Effect<readonly A[], E, R1>;
  readonly available: (styles: readonly A[]) => void;
  readonly unavailable: () => void;
  readonly report: (cause: Cause.Cause<E>) => Effect.Effect<unknown, never, R2>;
}): Effect.Effect<void, never, R1 | R2> {
  return Effect.matchCauseEffect(options.read, {
    onFailure: (cause) =>
      Effect.andThen(options.report(cause), Effect.sync(options.unavailable)),
    onSuccess: (styles) => Effect.sync(() => options.available(styles)),
  });
}
