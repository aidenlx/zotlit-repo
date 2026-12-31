import { Effect, Result } from "effect";

import { ShowInLibrary } from "@zotlit/obsidian-kit/show-in-library.ts";
import { decodeProtocolQuery } from "@zotlit/plugin-services/obsidian/protocol/link.ts";
import { showLinkOutcome } from "@zotlit/plugin-services/obsidian/protocol/notices.ts";
import { LinkOutcome } from "@zotlit/plugin-services/obsidian/protocol/outcome.ts";
import { linkHandler } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { publicLinks } from "@zotlit/protocol";

export const showInLibraryLink = linkHandler(
  publicLinks.showInLibrary,
  Effect.fn("protocol.handleShowInLibraryProtocol")(function* (data, parse) {
    const query = yield* decodeProtocolQuery(data, {
      action: "show-in-library",
      parse,
    });
    if (Result.isFailure(query)) return query.failure;
    yield* (yield* ShowInLibrary).show(query.success.indexedKey);
    return LinkOutcome.Opened();
  }, Effect.tap(showLinkOutcome)),
);
