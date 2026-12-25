import { Effect, Layer, Stream } from "effect";
import citationParseWorker from "virtual:citation-parse-worker";

import {
  CitationParse,
  layerCitationParse,
} from "@zotlit/citations/obsidian/citation-parse/service.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { DeviceStorage } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { layerLibrarySourceActions } from "@zotlit/plugin-services/obsidian/library-source/actions.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import {
  keySecretControl,
  librarySourceItems,
  librarySourceRebuild,
  onlineLibraryDataItems,
  onlineLibraryDataRebuild,
} from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import { packNotice } from "@zotlit/plugin-services/obsidian/managed-binary/pack-notice.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import {
  defineFeature,
  registration,
  serviceGroup,
} from "@zotlit/plugin-shell/obsidian/feature.ts";
import { advancedPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/advanced.ts";
import { zoteroPageSlots } from "@zotlit/plugin-shell/obsidian/setting-pages/zotero.ts";
import {
  layerZoteroReads,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";

import {
  layerZoteroReadsWebWorker,
  ZoteroReadsWebWorker,
} from "./zotero-reads/web-worker-client.ts";

/** The parse worker from the Resource Pack. Without it, the pack prompt shows, and the start waits until the pack changes. */
const layerPackCitationParse = Layer.unwrap(
  Effect.gen(function* () {
    const pack = yield* ResourcePackPlatform;
    const notices = yield* Effect.context<
      DeviceStorage | Notifier | PluginHost
    >();
    const source: Effect.Effect<Blob> = Effect.gen(function* () {
      for (;;) {
        const read = yield* Effect.result(pack.readScript(citationParseWorker));
        if (read._tag === "Success") return read.success;
        yield* packNotice(read.failure.status).pipe(Effect.provide(notices));
        yield* Stream.runHead(pack.changes);
      }
    });
    return layerCitationParse(source);
  }),
);

export const onlineLibraryCapabilities = defineFeature({
  name: "library capabilities",
  ...(__DEV__ && {
    onload({ plugin, stack, bridge }) {
      const lifetime = new AbortController();
      const registration = import("./replica-benchmark/register.ts").then(
        ({ registerReplicaBenchmark }) =>
          lifetime.signal.aborted
            ? undefined
            : registerReplicaBenchmark(plugin, lifetime.signal, bridge),
      );
      stack.defer(async () => {
        lifetime.abort();
        const settled = await registration;
        await settled?.();
      });
    },
  }),
  services: [
    serviceGroup(
      "ZoteroReads",
      { provides: [ZoteroReads], requires: [LibrarySource] },
      layerZoteroReads(
        Effect.gen(function* () {
          return (yield* LibrarySource).reads;
        }),
      ),
    ),
    serviceGroup(
      "CitationParse",
      { provides: [CitationParse], requires: [ResourcePackPlatform] },
      layerPackCitationParse,
    ),
    serviceGroup(
      "ZoteroReadsWebWorker",
      { provides: [ZoteroReadsWebWorker], requires: [] },
      layerZoteroReadsWebWorker,
    ),
  ],
  registrations: [
    registration("LibrarySourceActions", layerLibrarySourceActions),
  ],
  handles: ({ read }) => ({ librarySource: read(LibrarySource) }),
  settingTab: {
    slots: {
      [zoteroPageSlots.source]: (ctx) => librarySourceItems(ctx),
      [advancedPageSlots.onlineLibrary]: (ctx) => onlineLibraryDataItems(ctx),
    },
    rebuild: [librarySourceRebuild, onlineLibraryDataRebuild],
    controls: [keySecretControl],
  },
});
