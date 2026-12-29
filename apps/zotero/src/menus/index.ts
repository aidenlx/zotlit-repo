import { Effect, Layer } from "effect";

import { withLogCategory } from "@zotlit/shared/logging";

import { layerCollectionMenu } from "./collection.ts";
import { layerItemMenu } from "./item.ts";
import { layerObsidianLinks } from "./obsidian.ts";
import { layerReaderAnnotationMenu } from "./reader-annotation.ts";
import { layerReaderPageMenu } from "./reader-page.ts";

const log = withLogCategory("menus");

export const layerCompanionMenus = Layer.mergeAll(
  layerItemMenu,
  layerCollectionMenu,
  layerReaderAnnotationMenu,
  layerReaderPageMenu,
).pipe(
  Layer.provide(layerObsidianLinks),
  Layer.tap(() => log(Effect.logInfo("menus registered"))),
  Layer.provide(
    Layer.effectDiscard(
      Effect.acquireRelease(log(Effect.logInfo("registering menus")), () =>
        log(Effect.logInfo("menus torn down")),
      ),
    ),
  ),
);
