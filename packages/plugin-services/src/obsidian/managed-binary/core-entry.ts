import { Effect, Schema, SubscriptionRef } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import { readPackEntry } from "@zotlit/resource-pack/reader.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { CorePackPorts } from "./pack-platform.ts";

import { PACKS } from "#core/managed-binary/resource-pack.ts";

export interface CoreEntry {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly sha256: string;
}

export class CorePackDamaged extends Schema.TaggedError<
  CorePackDamaged,
  { readonly brand: unique symbol }
>()("CorePackDamaged", { label: Schema.String }) {
  override get message(): string {
    return m.settings_resource_pack_damaged({ pack: PACKS.core.name });
  }
}

export const readCoreEntry = Effect.fnUntraced(function* (
  { locate, open, pin }: Pick<CorePackPorts, "locate" | "open" | "pin">,
  source: string | PackScript,
): Effect.fn.Return<CoreEntry, PackFailure> {
  if (typeof source !== "string" && source.kind === "inline")
    return { bytes: new TextEncoder().encode(source.text), sha256: "inline" };
  const accepted = typeof source === "string" ? pin(source) : source.entry;
  if (!accepted)
    return yield* cannotFail("The build pins each entry that it reads", source);
  const location = yield* locate;
  if (!location) return yield* Effect.fail({ kind: "pack-absent" } as const);
  const read = yield* Effect.promise(() =>
    readPackEntry(open(location.url), accepted),
  );
  return read.ok ? read : yield* Effect.fail(read.failure);
});

/**
 * The read of one entry of the core Resource Pack, at each run of the Effect: on
 * iOS a read fetches the whole pack, so nothing reads before its first use. The
 * gate checked the pack, so a failure means that the pack is damaged, and the
 * gate asks to install it again.
 */
export const coreEntry = (
  core: CorePackPorts,
  {
    source,
    label,
    logCategory = ["managed-binary"],
  }: {
    readonly source: string | PackScript;
    readonly label: string;
    readonly logCategory?: readonly [string, ...string[]];
  },
): Effect.Effect<CoreEntry, CorePackDamaged> =>
  readCoreEntry(core, source).pipe(
    Effect.catch((failure) =>
      Effect.logWarning("The Resource Pack gave no entry").pipe(
        Effect.annotateLogs({ entry: label, failure }),
        withLogCategory(...logCategory),
        Effect.andThen(SubscriptionRef.set(core.damaged, true)),
        Effect.andThen(Effect.fail(CorePackDamaged.make({ label }))),
      ),
    ),
    Effect.withSpan("CorePack.read", { attributes: { entry: label } }),
  );
