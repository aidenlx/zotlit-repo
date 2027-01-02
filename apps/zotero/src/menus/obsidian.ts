import type { LaunchError } from "#kit/launcher.ts";
import type { FluentMessage } from "#lib/l10n.ts";
import { Context, Effect, Layer } from "effect";

import {
  buildBatchProtocolUrl,
  buildExploreProtocolUrl,
  buildImportAllNotesProtocolUrl,
  buildImportManyProtocolUrl,
  buildImportProtocolUrl,
  buildOpenAttachmentProtocolUrl,
  buildProtocolUrl,
  buildUpdateAllProtocolUrl,
} from "@zotlit/protocol";
import type {
  BatchUpdateRequest,
  ImportMode,
  ImportNotesRequest,
  ProtocolAction,
  UpdateScope,
} from "@zotlit/protocol";
import { failureFacts, logText } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import type { RowScope } from "./collection-scope.ts";

import { Dialogs } from "#kit/dialogs.ts";
import { L10n } from "#kit/l10n.ts";
import { Launcher } from "#kit/launcher.ts";
import { makeObsidianApiClient } from "#kit/obsidian-api-client.ts";
import { ProgressNotice } from "#kit/progress-notice.ts";
import { notifyUrl } from "#notify/shared.ts";
import { sourceReader } from "#notify/source.ts";
import { CompanionPrefs } from "#prefs/index.ts";
import { preferredPaneType } from "#prefs/pane-type.ts";

const log = withLogCategory("menus", "obsidian");

const URL_LENGTH_CAP = 2000;

type Launch = Effect.Effect<void, LaunchError>;

export class ObsidianLinks extends Context.Service<
  ObsidianLinks,
  {
    readonly open: (
      action: ProtocolAction,
      item: Zotero.Item,
      scope?: UpdateScope,
    ) => Launch;
    readonly openAttachment: (item: Zotero.Item) => Launch;
    readonly explore: (item: Zotero.Item, annotation?: string) => Launch;
    readonly updateAll: (scope: RowScope) => Launch;
    readonly updateMany: (
      items: readonly Zotero.Item[],
      scope?: UpdateScope,
    ) => Launch;
    readonly importAllNotes: (scope: RowScope) => Launch;
    readonly importNote: (itemID: number, mode: ImportMode) => Launch;
    readonly importNotes: (
      itemIDs: readonly number[],
      mode: ImportMode,
    ) => Launch;
  }
>()("zotlit/zotero/ObsidianLinks") {}

interface Notice {
  readonly title: FluentMessage;
  readonly message: FluentMessage;
}

interface BatchNotices {
  readonly label: "batch update" | "batch import";
  readonly count: number;
  readonly sending: FluentMessage;
  readonly sent: Notice;
  readonly failed: Notice;
}

type Batch =
  | (BatchNotices & {
      readonly kind: "update";
      readonly body: BatchUpdateRequest;
    })
  | (BatchNotices & {
      readonly kind: "import";
      readonly body: ImportNotesRequest;
    });

const PROTOCOL_MISMATCH: Notice = {
  title: { id: "zotlit-protocol-incompatible-title" },
  message: { id: "zotlit-protocol-incompatible-message" },
};
const OTHER_DATABASE: Notice = {
  title: { id: "zotlit-source-mismatch-title" },
  message: { id: "zotlit-source-mismatch-message" },
};
const ONLINE_LIBRARY: Notice = {
  title: { id: "zotlit-source-mismatch-online-title" },
  message: { id: "zotlit-source-mismatch-online-message" },
};

export const layerObsidianLinks = (version: string) =>
  Layer.effect(
    ObsidianLinks,
    Effect.gen(function* () {
      const launcher = yield* Launcher;
      const dialogs = yield* Dialogs;
      const l10n = yield* L10n;
      const progress = yield* ProgressNotice;
      const prefs = yield* CompanionPrefs;
      const readSource = yield* sourceReader;
      const client = yield* makeObsidianApiClient(version);
      const sourceId = () => readSource().sourceId;

      const text = (message: FluentMessage) =>
        Effect.map(l10n.formatValue(message), (value) => value ?? "");

      const putBatch = (base: string, batch: Batch): Effect.Effect<Notice> =>
        Effect.gen(function* () {
          const { label, count, sent, failed } = batch;
          const request =
            batch.kind === "update"
              ? client.literatureNotes.update({ payload: batch.body })
              : client.zoteroNotes.import({ payload: batch.body });
          return yield* request.pipe(
            Effect.tap(() =>
              Effect.logInfo("sent {label}").pipe(
                Effect.annotateLogs({ count }),
              ),
            ),
            Effect.as(sent),
            Effect.catch((error) =>
              Effect.gen(function* () {
                if (error._tag === "ClientUpdateRequired") {
                  yield* Effect.logWarning(
                    "obsidian rejected the client version",
                  );
                  return PROTOCOL_MISMATCH;
                }
                if (error._tag === "OnlineLibrarySource") {
                  yield* Effect.logWarning(
                    "obsidian refused the request: the online library is the source",
                  );
                  return ONLINE_LIBRARY;
                }
                if (error._tag === "Unauthorized") {
                  yield* Effect.logWarning(
                    "obsidian rejected the bearer token",
                  );
                  return OTHER_DATABASE;
                }
                yield* Effect.logWarning("failed to send {label}").pipe(
                  Effect.annotateLogs({ ...failureFacts(error) }),
                );
                return failed;
              }),
            ),
            Effect.annotateLogs({ base: logText("origin", base), label }),
          );
        });

      const launchOrPut = Effect.fnUntraced(function* (
        url: string,
        batch: Batch,
      ) {
        const { label, count } = batch;
        const size = { label, count, length: url.length };
        if (url.length <= URL_LENGTH_CAP) {
          yield* Effect.logInfo("opening obsidian ({label} link)").pipe(
            Effect.annotateLogs(size),
          );
          yield* launcher.open(url);
          return;
        }

        yield* Effect.logInfo("{label} link over cap, putting listener").pipe(
          Effect.annotateLogs(size),
        );
        const base = notifyUrl(prefs);
        if (base === undefined) {
          yield* Effect.logWarning("no notify URL for {label} fallback").pipe(
            Effect.annotateLogs({ label }),
          );
          const title = yield* text({
            id: "zotlit-batch-update-server-needed-title",
          });
          const message = yield* text({
            id: "zotlit-batch-update-server-needed-message",
          });
          yield* dialogs.alert(title, message);
          return;
        }

        const sending = yield* text(batch.sending);
        yield* progress.during(
          sending,
          Effect.gen(function* () {
            const notice = yield* putBatch(base, batch);
            const title = yield* text(notice.title);
            const message = yield* text(notice.message);
            return { title, message };
          }),
        );
      }, log);

      return ObsidianLinks.of({
        open: Effect.fnUntraced(function* (action, item, scope) {
          const url = buildProtocolUrl(action, item.id, {
            sourceId: sourceId(),
            scope,
            paneType: preferredPaneType(prefs),
          });
          yield* Effect.logInfo("opening obsidian").pipe(
            Effect.annotateLogs({
              action,
              itemID: item.id,
              scope,
              url: logText("obsidianLink", url),
            }),
          );
          yield* launcher.open(url);
        }, log),
        openAttachment: Effect.fnUntraced(function* (item) {
          const url = buildOpenAttachmentProtocolUrl(item.id, {
            sourceId: sourceId(),
            paneType: preferredPaneType(prefs),
          });
          yield* Effect.logInfo("opening obsidian (open-attachment)").pipe(
            Effect.annotateLogs({
              itemID: item.id,
              url: logText("obsidianLink", url),
            }),
          );
          yield* launcher.open(url);
        }, log),
        explore: Effect.fnUntraced(function* (item, annotation) {
          const url = buildExploreProtocolUrl(item.id, {
            sourceId: sourceId(),
            annotation,
            paneType: preferredPaneType(prefs),
          });
          yield* Effect.logInfo("opening obsidian (explore)").pipe(
            Effect.annotateLogs({
              itemID: item.id,
              annotation: annotation && logText("key", annotation),
              url: logText("obsidianLink", url),
            }),
          );
          yield* launcher.open(url);
        }, log),
        updateAll: Effect.fnUntraced(function* ({ groupID, collectionKey }) {
          const url = buildUpdateAllProtocolUrl(
            sourceId(),
            groupID,
            collectionKey,
          );
          yield* Effect.logInfo("opening obsidian (update-all)").pipe(
            Effect.annotateLogs({
              groupID,
              collectionKey: collectionKey && logText("key", collectionKey),
              url: logText("obsidianLink", url),
            }),
          );
          yield* launcher.open(url);
        }, log),
        importAllNotes: Effect.fnUntraced(function* ({
          groupID,
          collectionKey,
        }) {
          const url = buildImportAllNotesProtocolUrl(
            sourceId(),
            groupID,
            collectionKey,
          );
          yield* Effect.logInfo("opening obsidian (import-all-notes)").pipe(
            Effect.annotateLogs({
              groupID,
              collectionKey: collectionKey && logText("key", collectionKey),
              url: logText("obsidianLink", url),
            }),
          );
          yield* launcher.open(url);
        }, log),
        importNote: Effect.fnUntraced(function* (itemID, mode) {
          const url = buildImportProtocolUrl(itemID, {
            sourceId: sourceId(),
            mode,
          });
          yield* Effect.logInfo("opening obsidian (import link)").pipe(
            Effect.annotateLogs({
              itemID,
              mode,
              url: logText("obsidianLink", url),
            }),
          );
          yield* launcher.open(url);
        }, log),
        updateMany: Effect.fnUntraced(function* (items, scope) {
          const itemIDs = items.map((item) => item.id);
          const count = itemIDs.length;
          yield* launchOrPut(
            buildBatchProtocolUrl(itemIDs, { sourceId: sourceId(), scope }),
            {
              kind: "update",
              label: "batch update",
              body: { items: itemIDs, scope: scope ?? "full" },
              count,
              sending: { id: "zotlit-batch-update-sending-title" },
              sent: {
                title: { id: "zotlit-batch-update-sent-title" },
                message: {
                  id: "zotlit-batch-update-sent-message",
                  args: { count },
                },
              },
              failed: {
                title: { id: "zotlit-batch-update-failed-title" },
                message: { id: "zotlit-batch-update-failed-message" },
              },
            },
          );
        }),
        importNotes: Effect.fnUntraced(function* (itemIDs, mode) {
          const count = itemIDs.length;
          yield* launchOrPut(
            buildImportManyProtocolUrl(itemIDs, { sourceId: sourceId(), mode }),
            {
              kind: "import",
              label: "batch import",
              body: { items: [...itemIDs], mode },
              count,
              sending: { id: "zotlit-batch-import-sending-title" },
              sent: {
                title: { id: "zotlit-batch-import-sent-title" },
                message: {
                  id: "zotlit-batch-import-sent-message",
                  args: { count },
                },
              },
              failed: {
                title: { id: "zotlit-batch-import-failed-title" },
                message: { id: "zotlit-batch-import-failed-message" },
              },
            },
          );
        }),
      });
    }),
  );
