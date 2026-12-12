import { Effect, Option, Stream } from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { LibrarySourceView } from "./status.ts";
import {
  formatSyncTime,
  isProblem,
  runningSyncOf,
  statusText,
} from "./status.ts";
import { LibrarySource } from "./tag.ts";

export interface SyncActionView {
  /** The verb of the action. */
  readonly title: string;
  /** The words of the status row in the settings. */
  readonly status: string;
  /** What a tap does; `null` while the action is disabled. */
  readonly tap: "sync" | "open-settings" | null;
  readonly running: boolean;
  readonly problem: boolean;
}

export function syncActionOf(
  view: LibrarySourceView,
  formatTime: Parameters<typeof statusText>[1],
): SyncActionView {
  const { status } = view;
  const tap = view.actions.syncNow
    ? "sync"
    : status.kind === "no-key"
      ? "open-settings"
      : null;
  return {
    title:
      tap === "open-settings"
        ? m.library_view_sync_add_key()
        : m.library_view_sync_action(),
    status: statusText(status, formatTime),
    tap,
    running: status.kind === "starting" || runningSyncOf(status) !== null,
    problem: isProblem(status),
  };
}

/**
 * Syncs the online library now and reports the outcome in a notice. A sync
 * can end with a problem and no failure, so the notice reads the status after
 * it.
 */
export const syncOnlineLibrary: Effect.Effect<
  void,
  never,
  LibrarySource | Notifier
> = Effect.gen(function* () {
  const source = yield* LibrarySource;
  const synced = yield* source.syncNow.pipe(
    Effect.as(true),
    Effect.catchTag("UserCancelled", () => Effect.succeed(null)),
    Effect.catch((error) =>
      Effect.logWarning("The online library did not sync").pipe(
        Effect.annotateLogs({ error }),
        Effect.as(false),
      ),
    ),
  );
  if (synced === null) return;
  const { status } = yield* source.view;
  const notifier = yield* Notifier;
  if (isProblem(status))
    yield* notifier.show(statusText(status, formatSyncTime), {
      duration: 4000,
    });
  else if (synced)
    yield* notifier.show(m.notice_online_synced(), { duration: 2000 });
  else yield* notifier.show(m.notice_online_sync_failed(), { duration: 4000 });
}).pipe(Effect.withSpan("syncOnlineLibrary"));

export interface LibrarySync {
  readonly changes: Stream.Stream<SyncActionView>;
  readonly run: Effect.Effect<void>;
}

/** The sync action of a host whose library source is the online library. */
export const librarySync: Effect.Effect<
  Option.Option<LibrarySync>,
  never,
  LibrarySource | Notifier
> = Effect.gen(function* () {
  const source = yield* LibrarySource;
  if (source.active !== "web-api") return Option.none();
  const context = yield* Effect.context<LibrarySource | Notifier>();
  return Option.some({
    changes: Stream.map(source.viewChanges, (view) =>
      syncActionOf(view, formatSyncTime),
    ),
    run: Effect.provideContext(syncOnlineLibrary, context),
  });
});
