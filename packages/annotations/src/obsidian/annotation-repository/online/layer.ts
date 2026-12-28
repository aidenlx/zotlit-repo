import type { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import type { TargetOpener } from "#obsidian/attachment-open/open-target.ts";
import { Effect, Layer, Stream } from "effect";
import type { App } from "obsidian";

import { layerRequestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import type { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { onlineEditAccess } from "./edit-access.ts";
import { replicaRows } from "./replica-rows.ts";
import { layerUnsentSender } from "./sender.ts";
import { layerOnlineAnnotationRepository } from "./service.ts";
import { layerUnsentAnnotations } from "./unsent-annotations.ts";
import { layerUnsentLibrary } from "./unsent-library.ts";
import { zoteroOrg } from "./zotero-org.ts";

import { openUnsentStore } from "#core/unsent-annotation/store.ts";

export const layerOnlineAnnotations = (
  source: OnlineLibrary &
    Pick<LibrarySource["Service"], "askAccess" | "userReturns">,
  app: App,
): Layer.Layer<
  AnnotationRepository | UnsentLibrary,
  never,
  ZoteroReads | Notifier | TargetOpener | AnnotationViewReveal
> => {
  const wakes = Stream.merge(
    source.userReturns,
    Stream.fromEventListener(window, "online"),
  );
  return Layer.merge(
    Layer.unwrap(
      Effect.map(replicaRows, (rows) =>
        layerOnlineAnnotationRepository({
          access: onlineEditAccess(source),
          rows,
        }),
      ),
    ),
    layerUnsentLibrary(source, app),
  ).pipe(
    Layer.provide(layerUnsentSender(zoteroOrg(source, wakes))),
    Layer.provide(
      layerUnsentAnnotations(() => openUnsentStore(app.appId), {
        hides: Stream.fromEventListener(window, "visibilitychange"),
      }),
    ),
    Layer.provide(layerRequestUrlHttpClient),
  );
};
