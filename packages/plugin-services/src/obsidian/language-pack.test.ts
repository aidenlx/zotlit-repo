import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { readFile } from "node:fs/promises";
import { onTestFinished } from "vitest";

import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { MESSAGES_DIRECTORY } from "@zotlit/plugin-messages/language-pack-options";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import type { LanguagePacks } from "./language-pack.ts";
import { layerLanguagePack } from "./language-pack.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "./managed-binary/__fixtures__/managed-binary.ts";

const NAME = "zotlit-language-zh-cn";
const chinese = await readFile(`${MESSAGES_DIRECTORY}/zh-CN.json`);
const entries = { [NAME]: new Uint8Array(chinese) };
const pins = await acceptedPins(entries);
const packs: LanguagePacks = {
  "zh-CN": { kind: "pack", entry: { name: NAME, ...pins[NAME]! } },
};
const currentPack = await packFile(entries);

const startIn = (language: string, file: Uint8Array | null) => {
  onTestFinished(() => runtime.reset());
  return Layer.build(
    layerLanguagePack(packs).pipe(
      Layer.provide([
        layerPackDevice({ required: packDevice(file) }),
        layerTestObsidianEnv({ language }),
      ]),
    ),
  );
};

it.effect.each([
  { language: "zh", pack: "the pack", file: currentPack, locale: "zh-CN" },
  { language: "zh-CN", pack: "the pack", file: currentPack, locale: "zh-CN" },
  { language: "zh", pack: "no pack", file: null, locale: "en" },
  {
    language: "zh",
    pack: "a pack with no Language Pack",
    file: await packFile({}),
    locale: "en",
  },
  {
    language: "zh",
    pack: "a pack with another Language Pack",
    file: await packFile({ [NAME]: new TextEncoder().encode("{}") }),
    locale: "en",
  },
  { language: "fr", pack: "the pack", file: currentPack, locale: "en" },
  { language: "en", pack: "the pack", file: currentPack, locale: "en" },
])(
  "starts in $locale for an Obsidian in $language with $pack",
  ({ language, file, locale }) =>
    Effect.gen(function* () {
      yield* startIn(language, file);
      expect(runtime.getLocale()).toBe(locale);
    }),
);
