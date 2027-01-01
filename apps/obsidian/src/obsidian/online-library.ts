import { Effect } from "effect";
import { HttpClient } from "effect/http";
import attachmentStoreWorker from "virtual:attachment-store-worker";
import citationParseWorker from "virtual:citation-parse-worker";

import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import {
  CitationParse,
  layerCitationParse,
} from "@zotlit/citations/obsidian/citation-parse/service.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import {
  layerFileSync,
  FileSync,
} from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { layerAttachmentStore } from "@zotlit/plugin-services/obsidian/attachment-file/service.ts";
import {
  fileSyncItems,
  webDavControl,
} from "@zotlit/plugin-services/obsidian/attachment-file/settings-rows.ts";
import {
  layerWebDavAccount,
  WebDavAccount,
} from "@zotlit/plugin-services/obsidian/attachment-file/webdav-account.ts";
import { layerLibrarySourceActions } from "@zotlit/plugin-services/obsidian/library-source/actions.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import {
  fileSourceActive,
  keySecretControl,
  librarySourceItems,
  librarySourceRebuild,
  onlineLibraryDataItems,
  onlineLibraryDataRebuild,
} from "@zotlit/plugin-services/obsidian/library-source/settings-rows.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";
import { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";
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

import type { fileSources } from "./file-sync.ts";
import {
  layerZoteroReadsWebWorker,
  ZoteroReadsWebWorker,
} from "./zotero-reads/web-worker-client.ts";

export const onlineLibraryCapabilities = (
  sources: ReturnType<typeof fileSources>,
) =>
  defineFeature({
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
        "AttachmentStore",
        { provides: [AttachmentStore], requires: [ResourcePackPlatform] },
        layerAttachmentStore(attachmentStoreWorker),
      ),
      serviceGroup(
        "WebDavAccount",
        { provides: [WebDavAccount], requires: [] },
        layerWebDavAccount,
      ),
      serviceGroup(
        "FileSync",
        {
          provides: [FileSync],
          requires: [
            CloudFiles,
            AccountPlan,
            LibrarySource,
            WebDavAccount,
            HttpClient.HttpClient,
          ],
        },
        layerFileSync(sources),
      ),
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
        layerCitationParse(citationParseWorker),
      ),
      serviceGroup(
        "ZoteroReadsWebWorker",
        { provides: [ZoteroReadsWebWorker], requires: [ResourcePackPlatform] },
        layerZoteroReadsWebWorker,
      ),
    ],
    registrations: [
      registration("LibrarySourceActions", layerLibrarySourceActions),
    ],
    handles: ({ read }) => ({ librarySource: read(LibrarySource) }),
    settingTab: {
      slots: {
        [zoteroPageSlots.source]: (ctx) => [
          ...librarySourceItems(ctx),
          ...(fileSourceActive(ctx) ? [] : fileSyncItems(ctx)),
        ],
        [advancedPageSlots.onlineLibrary]: (ctx) => onlineLibraryDataItems(ctx),
      },
      rebuild: [librarySourceRebuild, onlineLibraryDataRebuild],
      controls: [keySecretControl, webDavControl],
    },
  });
