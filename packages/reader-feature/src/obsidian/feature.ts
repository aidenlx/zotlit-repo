import { Effect, Stream } from "effect";
import { apiVersion } from "obsidian";

import "@zotlit/obsidian-kit/covered-bottom.css";
import { isoDateText } from "@zotlit/obsidian-kit/date-text.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import "@zotlit/pdf-reader/styles.css";
import { registerPdfReader } from "@zotlit/pdf-reader/obsidian";
import {
  bridgeLog,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { defineFeature } from "@zotlit/plugin-shell/obsidian/feature.ts";
import * as m from "@zotlit/reader-messages/messages.ts";

import { packPdfjsData } from "./pdfjs-data.ts";
import { readerPage } from "./settings-page.ts";
import { readerSettings } from "./settings.ts";
import { readerT } from "./strings.ts";

import { provideReaderApi } from "#obsidian/interop/provider.ts";

import "./style.css";

const READER_VIEW_TYPE = "zotlit-pdf";

const LOG_AT = {
  debug: Effect.logDebug,
  info: Effect.logInfo,
  warn: Effect.logWarning,
  error: Effect.logError,
} as const;

export const reader = defineFeature({
  name: "reader",
  settings: [readerSettings],
  settingTab: { entries: { reader: () => [readerPage()] } },
  onload: ({ plugin, bridge, read }) => {
    const log = bridgeLog(bridge, "pdf-reader");
    let pdfjs: string | undefined;
    let described = false;
    const describe = () => {
      if (described) return;
      described = true;
      log.info("ZotLit Reader is running", {
        version: plugin.version,
        platform: Platform.isIosApp
          ? "ios"
          : Platform.isAndroidApp
            ? "android"
            : Platform.isMobile
              ? "mobile"
              : "desktop",
        obsidian: apiVersion,
        pdfjs,
      });
    };
    const registration = registerPdfReader(plugin, {
      viewType: READER_VIEW_TYPE,
      displayName: m.reader_view_name(),
      platform: Platform,
      data: packPdfjsData(
        read(ResourcePackPlatform).required,
        __ACCEPTED_BINARIES__,
        bridge,
      ),
      t: readerT,
      dateTime: isoDateText,
      report: (error, where) => {
        describe();
        log.error("The PDF reader reported an error", { error, ...where });
      },
      log: ({ level, area, message, fields }) => {
        describe();
        bridge.runSync(
          LOG_AT[level](message).pipe(
            Effect.annotateLogs(fields),
            withLogCategory("pdf-reader", area),
          ),
        );
      },
    });
    pdfjs = registration.api.pdfjsBuild;
    provideReaderApi(plugin, registration.api, (refusal) => {
      bridge.runAndForget(
        Effect.logWarning(
          "A plugin asked for a version of the ZotLit Reader API that this Reader does not give",
        ).pipe(Effect.annotateLogs({ ...refusal }), withLogCategory("interop")),
      );
    });
    const notifier = read(Notifier);
    plugin.register(
      bridge.subscribe(
        Stream.changes(
          Stream.map(
            read(PluginSettings).changes,
            (settings) => settings["reader.open-all-pdfs"],
          ),
        ),
        (on) => {
          if (registration.setTakeover(on) === "unavailable")
            bridge.runAndForget(notifier.show(m.reader_takeover_unavailable()));
        },
      ),
    );
  },
});
