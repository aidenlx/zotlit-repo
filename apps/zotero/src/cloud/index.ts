import { Effect, Layer } from "effect";

import type { WorkerLine } from "@zotlit/cloud-contract/lines";
import { LogCategory } from "@zotlit/shared/logging";

import { layerCompanionCloud } from "./cloud-api.ts";
import { attachCloud } from "./pane.tsx";
import { layerZoteroStorage } from "./zotero-storage.ts";

import { layerCredentialStore } from "#kit/credential-store.ts";
import {
  layerPrefsPaneEvents,
  PrefsPaneEvents,
} from "#kit/prefs-pane-events.ts";
import { layerZoteroSync } from "#kit/zotero-sync.ts";

export const layerCloud = (line: WorkerLine, clientVersion: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const panes = yield* PrefsPaneEvents;
      yield* panes.each(attachCloud);
      yield* Effect.logInfo("ZotLit Cloud file sync registered").pipe(
        Effect.annotateLogs({ line }),
      );
    }),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        layerCompanionCloud(line, clientVersion),
        layerCredentialStore,
        layerPrefsPaneEvents,
        layerZoteroStorage,
        layerZoteroSync,
      ),
    ),
    Layer.provide(Layer.succeed(LogCategory, ["cloud"])),
  );
