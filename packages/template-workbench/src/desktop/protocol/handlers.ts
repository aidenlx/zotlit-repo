import { Effect, Result } from "effect";
import type { ObsidianProtocolData } from "obsidian";

import {
  parseProtocolData,
  resolveProtocolItem,
} from "@zotlit/plugin-services/obsidian/protocol/link.ts";
import { LinkOutcome } from "@zotlit/plugin-services/obsidian/protocol/outcome.ts";
import { linkHandler } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { publicLinks } from "@zotlit/protocol";

import { showWorkbenchLinkOutcome } from "./notices.ts";

import { openTemplateDataExplorer } from "#desktop/data-explorer/register.ts";

export function workbenchLinks() {
  return [
    linkHandler(publicLinks.explore, (data, parse) =>
      handleExploreProtocol(data, parse).pipe(
        Effect.tap(showWorkbenchLinkOutcome),
      ),
    ),
  ];
}

const handleExploreProtocol = Effect.fn("protocol.handleExploreProtocol")(
  function* (
    data: ObsidianProtocolData,
    parse: typeof publicLinks.explore.query,
  ) {
    const action = "explore";
    const query = yield* parseProtocolData(data, { action, parse });
    if (Result.isFailure(query)) return query.failure;

    const ref = yield* resolveProtocolItem(query.success, action);
    if (Result.isFailure(ref)) return ref.failure;

    yield* openTemplateDataExplorer(
      {
        itemIndexedKey: ref.success.indexedKey,
        anchorAnnotationKey: query.success.annotation,
      },
      { paneType: query.success.paneType },
    );
    return LinkOutcome.Opened();
  },
);
