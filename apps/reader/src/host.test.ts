import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { readFile } from "node:fs/promises";
import { onTestFinished } from "vitest";

import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { layerLanguagePack } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import type { LanguagePacks } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";
import { gateTexts } from "@zotlit/plugin-shell/obsidian/__fixtures__/gate-texts.ts";
import { READER_MESSAGES_DIRECTORY } from "@zotlit/reader-messages/language-pack-options";
import { runtime } from "@zotlit/reader-messages/runtime.ts";

import { host } from "./host.ts";

const NAME = "reader-language-zh-cn";
const chinese = await readFile(`${READER_MESSAGES_DIRECTORY}/zh-CN.json`);
const entries = { [NAME]: new Uint8Array(chinese) };
const pins = await acceptedPins(entries);
const packs: LanguagePacks = {
  "zh-CN": { kind: "pack", entry: { name: NAME, ...pins[NAME]! } },
};
const currentPack = await packFile(entries);

const localeAfterStart = (
  language: string,
  { packs, file }: { packs: LanguagePacks; file: Uint8Array | null },
) => {
  onTestFinished(() => runtime.reset());
  return Layer.build(
    layerLanguagePack(packs).pipe(
      Layer.provide([
        layerPackDevice({ required: packDevice(file) }),
        layerTestObsidianEnv({ language }),
      ]),
    ),
  ).pipe(Effect.map(() => runtime.getLocale()));
};

it.effect.each([
  { language: "zh", pack: "the pack", file: currentPack, locale: "zh-CN" },
  { language: "zh", pack: "no pack", file: null, locale: "en" },
  { language: "fr", pack: "the pack", file: currentPack, locale: "en" },
])(
  "starts in $locale for an Obsidian in $language with $pack",
  ({ language, file, locale }) =>
    Effect.gen(function* () {
      const started = yield* localeAfterStart(language, { packs, file });
      expect(started).toBe(locale);
    }),
);

it.effect("brings its own Chinese Language Pack", () =>
  Effect.gen(function* () {
    const started = yield* localeAfterStart("zh", {
      packs: host.languagePacks,
      file: null,
    });
    expect(started).toBe("zh-CN");
  }),
);

it("speaks Chinese at the gate before the pack gives a language", () => {
  onTestFinished(() => runtime.reset());
  runtime.setTargetLocale("zh-CN");
  expect(gateTexts().filter((text) => !/\p{Script=Han}/u.test(text))).toEqual(
    [],
  );
});
