import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import type { TargetOpener } from "#obsidian/attachment-open/open-target.ts";
import { Layer, Stream } from "effect";

import { layerRequestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { onlineEditAccess, zoteroAccount } from "./edit-access.ts";
import { layerUnsentSender } from "./sender.ts";
import { layerOnlineAnnotationRepository } from "./service.ts";
import { layerUnsentAnnotations } from "./unsent-annotations.ts";
import { layerUnsentLibrary } from "./unsent-library.ts";

import { openUnsentStore } from "#core/unsent-annotation/store.ts";

export const layerOnlineAnnotations = (
  source: OnlineLibrary & Pick<LibrarySource["Service"], "returns">,
  appId: string,
): Layer.Layer<
  AnnotationRepository | UnsentLibrary,
  never,
  ZoteroReads | Notifier | TargetOpener
> => {
  const access = onlineEditAccess(source);
  const sender = layerUnsentSender({
    access,
    account: zoteroAccount(source),
    wakes: Stream.merge(
      source.returns,
      Stream.fromEventListener(window, "online"),
    ),
  });
  return Layer.merge(
    layerOnlineAnnotationRepository({ access }),
    layerUnsentLibrary(source).pipe(Layer.provide(sender)),
  ).pipe(
    Layer.provide(layerUnsentAnnotations(() => openUnsentStore(appId))),
    Layer.provide(layerRequestUrlHttpClient),
  );
};
