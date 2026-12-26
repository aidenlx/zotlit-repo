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

import { readCoreEntry } from "#obsidian/managed-binary/core-entry.ts";
import { ResourcePackPlatform } from "#obsidian/managed-binary/pack-platform.ts";

export type LanguagePacks = Readonly<Record<string, PackScript>>;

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
      const { core } = yield* ResourcePackPlatform;
      // The pack of a newer ZotLit can hold other messages than ZotLit Reader pins. English then stays.
      yield* readCoreEntry(core, source).pipe(
        Effect.map(({ bytes }) =>
          runtime.install(
            JSON.parse(new TextDecoder().decode(bytes)) as LanguagePack,
          ),
        ),
        Effect.catch((failure) =>
          failure.kind === "pack-absent"
            ? Effect.void
            : Effect.logWarning("The plugin stays in English", {
                locale,
                failure,
              }),
        ),
      );
    }).pipe(withLogCategory("i18n"), Effect.withSpan("LanguagePack.start")),
  );
