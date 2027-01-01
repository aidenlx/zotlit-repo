import { it } from "@effect/vitest";
import { Effect, SubscriptionRef } from "effect";
import { expect } from "vitest";

import type { PackScript } from "@zotlit/resource-pack/script.ts";

import {
  acceptedPins,
  damagedPack,
  packDevice,
  packFile,
} from "./__fixtures__/managed-binary.ts";
import { requiredEntry } from "./required-entry.ts";

const NAME = "zotero-reads-worker";
const TEXT = "(() => {postMessage(1)})();\n";
const bytes = new Uint8Array(new TextEncoder().encode(TEXT));
const pins = await acceptedPins({ [NAME]: bytes });
const pack = await packFile({ [NAME]: bytes });
const pinned: PackScript = {
  kind: "pack",
  entry: { name: NAME, ...pins[NAME]! },
};

const read = Effect.fnUntraced(function* (
  file: Uint8Array | null,
  source: string | PackScript,
) {
  const device = packDevice(file, "1.0.0", pins);
  const text = yield* requiredEntry(device, { source, label: "worker" }).pipe(
    Effect.map((entry) => new TextDecoder().decode(entry.bytes)),
    Effect.catch(({ _tag }) => Effect.succeed(_tag)),
  );
  return { text, damaged: yield* SubscriptionRef.get(device.damaged) };
});

it.effect.each<[string, Uint8Array | null, string | PackScript]>([
  ["an entry by its name", pack, NAME],
  ["the script that the build pins", pack, pinned],
  ["an inline script, with no pack", null, { kind: "inline", text: TEXT }],
])("reads %s", ([, file, source]) =>
  Effect.gen(function* () {
    const answer = yield* read(file, source);
    expect(answer).toEqual({ text: TEXT, damaged: false });
  }),
);

it.effect.each<[string, Uint8Array]>([
  ["an entry that does not read", damagedPack(pack)],
  ["no entry", await packFile({})],
])("calls a pack with %s damaged", ([, file]) =>
  Effect.gen(function* () {
    const answer = yield* read(file, NAME);
    expect(answer).toEqual({ text: "RequiredPackDamaged", damaged: true });
  }),
);
