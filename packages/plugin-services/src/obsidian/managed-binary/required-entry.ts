import { Effect, Schema, SubscriptionRef } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import { readPackEntry } from "@zotlit/resource-pack/reader.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { RequiredPackPorts } from "./pack-platform.ts";

export interface RequiredEntry {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly sha256: string;
}

export class RequiredPackDamaged extends Schema.TaggedError<
  RequiredPackDamaged,
  { readonly brand: unique symbol }
>()("RequiredPackDamaged", { pack: Schema.String, label: Schema.String }) {
  override get message(): string {
    return m.settings_resource_pack_damaged({ pack: this.pack });
  }
}

export const readRequiredEntry = Effect.fnUntraced(function* (
  { locate, open, pin }: Pick<RequiredPackPorts, "locate" | "open" | "pin">,
  source: string | PackScript,
): Effect.fn.Return<RequiredEntry, PackFailure> {
  if (typeof source !== "string" && source.kind === "inline")
    return { bytes: new TextEncoder().encode(source.text), sha256: "inline" };
  const accepted = typeof source === "string" ? pin(source) : source.entry;
  if (!accepted)
    return yield* cannotFail("The build pins each entry that it reads", source);
  const location = yield* locate;
  if (!location) return yield* Effect.fail({ kind: "pack-absent" } as const);
  const read = yield* Effect.promise(() =>
    readPackEntry(open(location.path), accepted),
  );
  return read.ok ? read : yield* Effect.fail(read.failure);
});

export const requiredEntry = (
  required: RequiredPackPorts,
  {
    source,
    label,
    logCategory = ["managed-binary"],
  }: {
    readonly source: string | PackScript;
    readonly label: string;
    readonly logCategory?: readonly [string, ...string[]];
  },
): Effect.Effect<RequiredEntry, RequiredPackDamaged> =>
  readRequiredEntry(required, source).pipe(
    Effect.catch((failure) =>
      Effect.logWarning("The required pack gave no entry").pipe(
        Effect.annotateLogs({ pack: required.name, entry: label, failure }),
        withLogCategory(...logCategory),
        Effect.andThen(SubscriptionRef.set(required.damaged, true)),
        Effect.andThen(
          Effect.fail(RequiredPackDamaged.make({ pack: required.name, label })),
        ),
      ),
    ),
    Effect.withSpan("RequiredPack.read", { attributes: { entry: label } }),
  );
