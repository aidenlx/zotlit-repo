import type { Context, Scope } from "effect";
import { Cause, Duration, Effect, Layer, RcRef, Schema } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";

import type {
  PackEntry,
  PackEntryRefused,
  PackEntrySpec,
  PackStatusApi,
  ReadyPackEntry,
} from "./pack-entry.ts";
import { makePackEntry } from "./pack-entry.ts";
import type { ResourcePackPlatform } from "./pack-platform.ts";

class EngineReleaseError extends Schema.TaggedError<
  EngineReleaseError,
  { readonly brand: unique symbol }
>()("EngineReleaseError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const messageOf = (cause: unknown) =>
  Error.isError(cause) ? cause.message : String(cause);

export interface PackBinary<
  Engine extends AsyncDisposable | Disposable,
> extends Pick<PackEntrySpec, "pack" | "label"> {
  readonly id: string;
  readonly logCategory: readonly [string, ...string[]];
  readonly createEngine: (binary: Uint8Array<ArrayBuffer>) => Promise<Engine>;
}

export interface PackBinaryApi<
  Engine extends Disposable | AsyncDisposable,
> extends PackStatusApi {
  /** The shared engine, or null when the plugin unloads. */
  readonly getEngine: Effect.Effect<
    Engine | null,
    PackEntryRefused,
    Scope.Scope
  >;
}

export function layerPackBinary<
  Id,
  Engine extends Disposable | AsyncDisposable,
>(
  tag: Context.Service<Id, PackBinaryApi<Engine>>,
  binary: PackBinary<Engine>,
): Layer.Layer<Id, never, ResourcePackPlatform> {
  return Layer.effect(tag, makePackBinary(binary));
}

const makePackBinary = Effect.fn("PackBinary.make")(function* <
  Engine extends Disposable | AsyncDisposable,
>({ pack, id, label, logCategory, createEngine }: PackBinary<Engine>) {
  const logError = (message: string, error: unknown) =>
    Effect.logError(message).pipe(
      Effect.annotateLogs({ binary: id, error }),
      withLogCategory(...logCategory),
    );
  const startEngine = ({ bytes }: ReadyPackEntry) =>
    Effect.tryPromise({
      try: () => createEngine(bytes),
      catch: (cause) => ({ detail: messageOf(cause), cause }),
    }).pipe(
      Effect.tapError(({ cause }) =>
        logError("The binary did not start", cause),
      ),
    );
  const release = (engine: Engine) =>
    Effect.tryPromise({
      try: async () => {
        if (Symbol.asyncDispose in engine) await engine[Symbol.asyncDispose]();
        else engine[Symbol.dispose]();
      },
      catch: (cause) =>
        EngineReleaseError.make({ message: messageOf(cause), cause }),
    }).pipe(
      Effect.catchCause((cause) =>
        logError("Could not release the binary engine", Cause.squash(cause)),
      ),
    );
  const sharedEngine = yield* RcRef.make({
    acquire: Effect.suspend(() => entry.read).pipe(
      Effect.flatMap((ready) =>
        Effect.acquireRelease(
          entry.start(ready, startEngine(ready)),
          (engine) => release(engine),
        ),
      ),
    ),
    idleTimeToLive: Duration.infinity,
  });
  const entry: PackEntry = yield* makePackEntry({
    pack,
    source: id,
    label,
    logCategory,
    watched: true,
    onPackChange: RcRef.invalidate(sharedEngine),
  });
  return {
    pack,
    check: entry.check,
    current: entry.current,
    changes: entry.changes,
    getEngine: entry.state.pipe(
      Effect.flatMap(({ state }) =>
        state === "closed"
          ? Effect.succeed(null)
          : Effect.uninterruptible(RcRef.get(sharedEngine)),
      ),
      Effect.withSpan("PackBinary.getEngine"),
    ),
  } satisfies PackBinaryApi<Engine>;
});
