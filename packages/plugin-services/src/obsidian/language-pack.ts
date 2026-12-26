import { Effect, Layer } from "effect";

import type { LanguagePack } from "@zotlit/obsidian-i18n";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import {
  bridgeLog,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { resolvePluginLocale } from "@zotlit/plugin-kernel/i18n/locale.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import type { PackScript } from "@zotlit/resource-pack/script.ts";

import { makePackEntry } from "#obsidian/managed-binary/pack-entry.ts";

/** The Language Pack of each translated locale, by its locale. */
export type LanguagePacks = Readonly<Record<string, PackScript>>;

/**
 * Reads the Language Pack of Obsidian's language once, before a feature renders
 * a message, so that the interface has one language until the next start.
 * Without the pack it stays in the base locale.
 */
export const layerLanguagePack = (packs: LanguagePacks) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const { language } = yield* ObsidianEnv;
      const locale = resolvePluginLocale(language);
      const context = yield* Effect.context();
      runtime.setLogger(
        bridgeLog({ runSync: Effect.runSyncWith(context) }, "i18n"),
      );
      runtime.setTargetLocale(locale);
      const source = packs[locale];
      if (!source) return;
      const entry = yield* makePackEntry({
        pack: "core",
        source,
        label: `${locale} Language Pack`,
        logCategory: ["i18n"],
      });
      yield* entry.read.pipe(
        Effect.map(({ bytes }) =>
          runtime.install(
            JSON.parse(new TextDecoder().decode(bytes)) as LanguagePack,
          ),
        ),
        Effect.ignore,
      );
    }).pipe(
      Effect.scoped,
      withLogCategory("i18n"),
      Effect.withSpan("LanguagePack.start"),
    ),
  );
