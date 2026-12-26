import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { onTestFinished } from "vitest";

import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { PACKS } from "@zotlit/plugin-services/core/managed-binary/resource-pack.ts";
import { layerLanguagePack } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import type { LanguagePacks } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import {
  acceptedPins,
  layerPackDevice,
  packDevice,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { readerT } from "@zotlit/reader-feature/obsidian/strings.ts";
import basePack from "@zotlit/reader-messages/en.json";
import { runtime } from "@zotlit/reader-messages/runtime.ts";
import { targetLocaleMessages } from "@zotlit/reader-messages/target-locale-messages.ts";

import { host } from "./host.ts";

const NAME = "reader-language-zh-cn";
const chinese = await readFile(
  fileURLToPath(import.meta.resolve("@zotlit/reader-messages/zh-CN.json")),
);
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
        layerPackDevice({ core: packDevice(file) }),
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

it.effect.each([
  "pdf_reader_error_pack_absent",
  "pdf_reader_error_pack_outdated",
  "pdf_reader_error_reader_outdated",
  "pdf_reader_error_pack_damaged",
  "pdf_reader_open_community_plugins",
] as const)("asks in Chinese for the pack that brings Chinese: %s", (key) =>
  Effect.gen(function* () {
    yield* localeAfterStart("zh", { packs, file: null });
    expect(readerT(key)).toMatch(/\p{Script=Han}/u);
  }),
);

it("is in main.js in Chinese for each message that names a pack", () => {
  const prompts = Object.entries(basePack.messages)
    .filter(([, message]) =>
      ['"name":"pack"', PACKS.core.name].some((name) =>
        JSON.stringify(message).includes(name),
      ),
    )
    .map(([id]) => id);
  expect(prompts).toContain("pdf_reader_error_pack_absent");
  expect(
    prompts.filter((id) => !(id in targetLocaleMessages["zh-CN"]!)),
  ).toEqual([]);
});
