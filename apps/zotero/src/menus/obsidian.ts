import type { LaunchError } from "#kit/launcher.ts";
import type { FluentMessage } from "#lib/l10n.ts";
import { Context, Effect, Layer, Schema } from "effect";
import {
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
} from "effect/http";

import {
  buildBatchProtocolUrl,
  buildExploreProtocolUrl,
  buildImportAllNotesProtocolUrl,
  buildImportManyProtocolUrl,
  buildImportProtocolUrl,
  buildOpenAttachmentProtocolUrl,
  buildProtocolUrl,
  buildUpdateAllProtocolUrl,
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
  SOURCE_MISMATCH_STATUS,
  sourceMismatchResponseSchema,
} from "@zotlit/protocol";
import type {
  BatchUpdateRequest,
  ImportMode,
  ImportNotesRequest,
  ProtocolAction,
  UpdateScope,
} from "@zotlit/protocol";
import { encodeJson } from "@zotlit/shared/json";
import { failureFacts, logText } from "@zotlit/shared/log-text";
import { withLogCategory } from "@zotlit/shared/logging";

import type { RowScope } from "./collection-scope.ts";

import { Dialogs } from "#kit/dialogs.ts";
import { L10n } from "#kit/l10n.ts";
import { Launcher } from "#kit/launcher.ts";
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

interface Batch {
  readonly label: "batch update" | "batch import";
  readonly path: string;
  readonly body: BatchUpdateRequest | ImportNotesRequest;
  readonly count: number;
  readonly sending: FluentMessage;
  readonly sent: Notice;
  readonly failed: Notice;
}

class ListenerAddressError extends Schema.TaggedError<
  ListenerAddressError,
  { readonly brand: unique symbol }
>()("ListenerAddressError", { cause: Schema.Defect() }) {}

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

export const layerObsidianLinks = Layer.effect(
  ObsidianLinks,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const launcher = yield* Launcher;
    const dialogs = yield* Dialogs;
    const l10n = yield* L10n;
    const progress = yield* ProgressNotice;
    const prefs = yield* CompanionPrefs;
    const readSource = yield* sourceReader;
    const sourceId = () => readSource().sourceId;

    const text = (message: FluentMessage) =>
      Effect.map(l10n.formatValue(message), (value) => value ?? "");

    const putBatch = (
      base: string,
      { label, path, body, count, sent, failed }: Batch,
    ): Effect.Effect<Notice> =>
      Effect.gen(function* () {
        const url = yield* Effect.try({
          try: () => new URL(path, base),
          catch: (cause) => ListenerAddressError.make({ cause }),
        });
        const json = yield* encodeJson(body);
        const response = yield* client.execute(
          HttpClientRequest.put(url).pipe(
            HttpClientRequest.setHeaders({
              [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
              [SOURCE_ID_HEADER]: sourceId(),
            }),
            HttpClientRequest.bodyText(json, "application/json"),
          ),
        );
        if (response.status === 426) {
          yield* Effect.logWarning("obsidian rejected protocol version");
          return PROTOCOL_MISMATCH;
        }
        if (response.status === SOURCE_MISMATCH_STATUS) {
          const reason = yield* HttpIncomingMessage.schemaBodyJson(
            sourceMismatchResponseSchema,
          )(response).pipe(
            Effect.map((refusal) => refusal.reason),
            Effect.orElseSucceed(() => undefined),
          );
          yield* Effect.logWarning("obsidian rejected source id").pipe(
            Effect.annotateLogs({ reason }),
          );
          return reason === "online-library" ? ONLINE_LIBRARY : OTHER_DATABASE;
        }
        if (response.status < 200 || response.status > 299) {
          yield* Effect.logWarning("failed to send {label}").pipe(
            Effect.annotateLogs({ status: response.status }),
          );
          return failed;
        }
        yield* Effect.logInfo("sent {label}").pipe(
          Effect.annotateLogs({ count }),
        );
        return sent;
      }).pipe(
        Effect.catch((error) =>
          Effect.as(
            Effect.logWarning("failed to send {label}").pipe(
              Effect.annotateLogs({ ...failureFacts(error) }),
            ),
            failed,
          ),
        ),
        Effect.annotateLogs({ base: logText("origin", base), label }),
      );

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
      importAllNotes: Effect.fnUntraced(function* ({ groupID, collectionKey }) {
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
            label: "batch update",
            path: "/literature-notes",
            body: { items: itemIDs, scope },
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
            label: "batch import",
            path: "/zotero-notes",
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
