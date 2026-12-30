import { Effect, Schema, SubscriptionRef } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { PackFailure } from "@zotlit/resource-pack/format.ts";
import type { AcceptedEntry } from "@zotlit/resource-pack/pins.ts";
import { entryBytes, readPackTexts } from "@zotlit/resource-pack/reader.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { RequiredPackPorts } from "./pack-platform.ts";

export interface RequiredEntry {
  readonly bytes: Uint8Array<ArrayBuffer>;
}

type PackReadPorts = Pick<RequiredPackPorts, "locate" | "open" | "pin">;

export class RequiredPackDamaged extends Schema.TaggedError<
  RequiredPackDamaged,
  { readonly brand: unique symbol }
>()("RequiredPackDamaged", { pack: Schema.String, label: Schema.String }) {
  override get message(): string {
    return m.settings_resource_pack_damaged({ pack: this.pack });
  }
}

const readText = Effect.fnUntraced(function* (
  { locate, open, pin }: PackReadPorts,
  source: string | AcceptedEntry,
): Effect.fn.Return<Uint8Array<ArrayBuffer>, PackFailure> {
  const accepted = typeof source === "string" ? pin(source) : source;
  if (!accepted)
    return yield* cannotFail("The build pins each entry that it reads", source);
  const location = yield* locate;
  if (!location) return yield* Effect.fail({ kind: "pack-absent" } as const);
  const read = yield* Effect.promise(() =>
    readPackTexts(open(location.path), [accepted]),
  );
  return read.ok
    ? read.texts.get(accepted.name)!
    : yield* Effect.fail(read.failure);
});

export const readRequiredEntry = Effect.fnUntraced(function* (
  ports: PackReadPorts,
  source: string | PackScript,
): Effect.fn.Return<RequiredEntry, PackFailure> {
  if (typeof source !== "string" && source.kind === "inline")
    return { bytes: new TextEncoder().encode(source.text) };
  const text = yield* readText(
    ports,
    typeof source === "string" ? source : source.entry,
  );
  return { bytes: yield* Effect.promise(() => entryBytes(text)) };
});

interface EntryUse {
  readonly label: string;
  readonly logCategory?: readonly [string, ...string[]];
}

const reportDamaged =
  (
    required: RequiredPackPorts,
    { label, logCategory = ["managed-binary"] }: EntryUse,
  ) =>
  <A>(read: Effect.Effect<A, PackFailure>) =>
    read.pipe(
      Effect.catch((failure) =>
        Effect.logWarning("The required pack gave no entry").pipe(
          Effect.annotateLogs({ pack: required.name, entry: label, failure }),
          withLogCategory(...logCategory),
          Effect.andThen(SubscriptionRef.set(required.damaged, true)),
          Effect.andThen(
            Effect.fail(
              RequiredPackDamaged.make({ pack: required.name, label }),
            ),
          ),
        ),
      ),
      Effect.withSpan("RequiredPack.read", { attributes: { entry: label } }),
    );

export const requiredEntry = (
  required: RequiredPackPorts,
  { source, ...use }: EntryUse & { readonly source: string | PackScript },
): Effect.Effect<RequiredEntry, RequiredPackDamaged> =>
  readRequiredEntry(required, source).pipe(reportDamaged(required, use));

/** The packed text of an entry, for a reader that decodes it with `entryContent`. */
export const requiredEntryText = (
  required: RequiredPackPorts,
  { name, ...use }: EntryUse & { readonly name: string },
): Effect.Effect<Uint8Array<ArrayBuffer>, RequiredPackDamaged> =>
  readText(required, name).pipe(reportDamaged(required, use));
