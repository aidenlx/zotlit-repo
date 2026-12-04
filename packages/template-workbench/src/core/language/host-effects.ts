import type { Effect, Fiber } from "effect";
import { Schema } from "effect";

export type WorkbenchRunner = <A, E>(
  effect: Effect.Effect<A, E>,
) => Fiber.Fiber<A, E>;

export class WorkbenchHostError extends Schema.TaggedError<
  WorkbenchHostError,
  { readonly brand: unique symbol }
>()("WorkbenchHostError", { cause: Schema.Defect() }) {}
