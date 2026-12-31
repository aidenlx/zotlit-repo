import { Effect, Result } from "effect";

import { decodeProtocolQuery } from "@zotlit/plugin-services/obsidian/protocol/link.ts";
import { showLinkOutcome } from "@zotlit/plugin-services/obsidian/protocol/notices.ts";
import { LinkOutcome } from "@zotlit/plugin-services/obsidian/protocol/outcome.ts";
import { linkHandler } from "@zotlit/plugin-shell/obsidian/feature.ts";
import { publicLinks } from "@zotlit/protocol";

import { TargetOpener } from "./open-target.ts";

export const readerLink = linkHandler(
  publicLinks.openInReader,
  Effect.fn("protocol.handleOpenInReaderProtocol")(function* (data, parse) {
    const query = yield* decodeProtocolQuery(data, {
      action: "open-in-reader",
      parse,
    });
    if (Result.isFailure(query)) return query.failure;
    yield* (yield* TargetOpener).open(
      { kind: "attachment", attachmentKey: query.success.indexedKey },
      false,
    );
    return LinkOutcome.Opened();
  }, Effect.tap(showLinkOutcome)),
);
