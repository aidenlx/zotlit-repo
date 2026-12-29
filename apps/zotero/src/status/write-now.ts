import { Effect } from "effect";

import { manualOutcomeMessages } from "./model.ts";

import { getLogger } from "#kit/log.ts";
import { ProgressNotice } from "#kit/progress-notice.ts";
import { docsUrl } from "#lib/docs-url.ts";
import { requireMessage } from "#lib/l10n.ts";
import { WalCheckpoint } from "#notify/freshness.ts";

const logger = getLogger(["zotlit", "zotero", "database-status"]);

const writeOutcome = Effect.gen(function* () {
  const checkpoint = yield* WalCheckpoint;
  const outcome = yield* checkpoint.writeNow;
  if (outcome === "unavailable") {
    logger.warn("manual wal checkpoint became unavailable");
  }
  const copy = manualOutcomeMessages(
    outcome === "unavailable" ? "failed" : outcome,
  );
  const failed = outcome === "failed" || outcome === "unavailable";
  const debugLogsUrl = yield* docsUrl("/docs/how-to/collect-debug-logs");
  const [title, message] = yield* Effect.promise(() =>
    Promise.all([
      requireMessage(copy.title),
      requireMessage(copy.message, failed ? { debugLogsUrl } : undefined),
    ]),
  );
  return { title, message };
});

export const showWriteOutcome = Effect.fnUntraced(function* (window: Window) {
  const progress = yield* ProgressNotice;
  const running = yield* Effect.promise(() =>
    requireMessage("zotlit-database-write-running-title"),
  );
  yield* progress.during(running, writeOutcome, window);
});
