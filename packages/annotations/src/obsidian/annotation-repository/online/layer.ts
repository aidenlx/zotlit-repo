import type { AnnotationViewReveal } from "#obsidian/annot-view/view-reveal.ts";
import type { AnnotationRepository } from "#obsidian/annotation-repository/service.ts";
import type { TargetOpener } from "#obsidian/attachment-open/open-target.ts";
import { Effect, Layer, Stream } from "effect";
import type { App } from "obsidian";

import { layerRequestUrlHttpClient } from "@zotlit/obsidian-kit/http-client.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";
import { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { onlineEditAccess, presentOnlineZotero } from "./edit-access.ts";
import { localEditAccess, presentLocalZotero } from "./local-access.ts";
import { localRows } from "./local-rows.ts";
import { localZotero } from "./local-zotero.ts";
import { replicaRows } from "./replica-rows.ts";
import type { SendTarget } from "./send-target.ts";
import { layerUnsentSender } from "./sender.ts";
import { layerOnlineAnnotationRepository } from "./service.ts";
import { layerUnsentAnnotations } from "./unsent-annotations.ts";
import type { PresentZotero } from "./unsent-library.ts";
import { layerUnsentLibrary } from "./unsent-library.ts";
import { zoteroOrg } from "./zotero-org.ts";

import { openUnsentStore } from "#core/unsent-annotation/store.ts";

export const layerOnlineAnnotations = (
  source: OnlineLibrary &
    Pick<LibrarySource["Service"], "askAccess" | "userReturns">,
  app: App,
) =>
  Layer.unwrap(
    Effect.map(replicaRows, (rows) =>
      layerAnnotationsOf(
        {
          access: onlineEditAccess(source),
          rows,
          sendTarget: zoteroOrg(
            source,
            Stream.merge(
              source.userReturns,
              Stream.fromEventListener(window, "online"),
            ),
          ),
          present: presentOnlineZotero(source),
        },
        app,
      ),
    ),
  );

export const layerLocalAnnotations = (app: App) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const api = yield* ZoteroLocalApi;
      const reads = yield* ZoteroReads;
      const rows = yield* localRows;
      const sendTarget = yield* localZotero(
        api,
        Stream.fromEventListener(window, "focus"),
      );
      return layerAnnotationsOf(
        {
          access: localEditAccess(api, rows),
          rows,
          sendTarget,
          present: presentLocalZotero(api, rows, reads),
        },
        app,
      );
    }),
  );

const layerAnnotationsOf = (
  zotero: Parameters<typeof layerOnlineAnnotationRepository>[0] & {
    readonly sendTarget: SendTarget;
    readonly present: PresentZotero;
  },
  app: App,
): Layer.Layer<
  AnnotationRepository | UnsentLibrary,
  never,
  ZoteroReads | Notifier | TargetOpener | AnnotationViewReveal
> =>
  Layer.merge(
    layerOnlineAnnotationRepository(zotero),
    layerUnsentLibrary(zotero.present, app),
  ).pipe(
    Layer.provide(layerUnsentSender(zotero.sendTarget)),
    Layer.provide(
      layerUnsentAnnotations(() => openUnsentStore(app.appId), {
        hides: Stream.fromEventListener(window, "visibilitychange"),
      }),
    ),
    Layer.provide(layerRequestUrlHttpClient),
  );
