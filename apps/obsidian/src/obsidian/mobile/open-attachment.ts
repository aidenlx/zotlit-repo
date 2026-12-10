import { Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http";
import type { PaneType } from "obsidian";

import {
  layerFileHttpClient,
  openCloudFile,
} from "@zotlit/account/core/file-source.ts";
import { CloudFiles } from "@zotlit/account/obsidian/cloud-files.ts";
import { TargetOpener } from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import type {
  OpenOutcome,
  OpenTarget,
} from "@zotlit/annotations/obsidian/attachment-open/open-target.ts";
import { ReaderOpenFailed } from "@zotlit/annotations/obsidian/pdf-reader/service.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import type { ReaderStatus } from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import {
  readerInstalled,
  readerStatus,
  readerStatusCopy,
} from "@zotlit/annotations/obsidian/reader-connection/status.ts";
import { PRICING_URL } from "@zotlit/cloud-contract";
import { formatAnnotationSubpath, itemWebUrl } from "@zotlit/db";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { AccountPlan } from "@zotlit/obsidian-kit/account-plan.ts";
import type { NoticeContent } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier, withOutcome } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianApp } from "@zotlit/obsidian-kit/obsidian-app.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type {
  AttachmentSource,
  FileUnavailableReason,
} from "@zotlit/plugin-services/worker/attachment-file/source.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type DocumentSource = Parameters<ReaderApi["openSource"]>[0];

/**
 * Why Open on Mobile shows a notice in place of the ZotLit Reader, in the
 * order `open` checks: the user hears the first one that holds.
 *
 * | Refusal | Why it stands here |
 * |---|---|
 * | `no-cloud` | A build with no ZotLit Cloud; no step of the user helps. |
 * | `group-library` | ZotLit Cloud holds no group file; signing in would not help. |
 * | `signed-out` | Only a signed-in account can ask ZotLit Cloud. |
 * | the answer of ZotLit Cloud | Offline, no plan, no file or a web snapshot. |
 * | `reader` | A free step, worth it only once ZotLit Cloud holds the file. |
 */
export type OpenRefusal =
  | { readonly kind: "no-cloud" }
  | { readonly kind: "group-library" }
  | { readonly kind: "signed-out" }
  | Exclude<
      FileUnavailableReason,
      { readonly kind: "over-size-limit" | "group-library" }
    >
  | {
      readonly kind: "reader";
      readonly status: Exclude<ReaderStatus, "connected">;
    };

export interface RefusalActions {
  /** The zotero.org page of the attachment, when the library has one. */
  readonly web: string | null;
  readonly signIn: () => void;
  readonly open: (url: string) => void;
}

const READER_TITLES: Record<
  Exclude<ReaderStatus, "connected">,
  () => string
> = {
  install: () => m.notice_open_mobile_reader_install(),
  "turn-on": () => m.notice_open_mobile_reader_turn_on(),
  "update-reader": () =>
    m.notice_open_mobile_reader_update({ plugin: "ZotLit Reader" }),
  "update-zotlit": () =>
    m.notice_open_mobile_reader_update({ plugin: "ZotLit" }),
};

export function refusalNotice(
  refusal: OpenRefusal,
  actions: RefusalActions,
): NoticeContent {
  const { web } = actions;
  const onZotero =
    web === null
      ? []
      : [
          {
            label: m.notice_open_mobile_web_action(),
            run: () => actions.open(web),
          },
        ];
  switch (refusal.kind) {
    case "group-library":
      return { title: m.notice_open_mobile_group_library(), actions: onZotero };
    case "not-in-source":
      return { title: m.notice_open_mobile_not_in_cloud(), actions: onZotero };
    case "several-files":
      return { title: m.notice_open_mobile_several_files(), actions: onZotero };
    case "no-cloud":
      return { title: m.notice_open_mobile_unsupported(), actions: onZotero };
    case "plan-required":
      return {
        title: m.notice_open_mobile_plan_required(),
        actions: [
          {
            label: m.notice_open_mobile_plans_action(),
            run: () => actions.open(PRICING_URL),
          },
        ],
      };
    case "signed-out":
      return {
        title: m.notice_open_mobile_signed_out(),
        actions: [
          { label: m.settings_account_sign_in_action(), run: actions.signIn },
        ],
      };
    case "offline":
      return { title: m.notice_open_mobile_offline() };
    case "reader": {
      const { action } = readerStatusCopy(refusal.status);
      return {
        title: READER_TITLES[refusal.status](),
        actions:
          action === null
            ? []
            : [{ label: action.label, run: () => actions.open(action.url) }],
      };
    }
  }
}

const documentSource = (
  {
    key,
    name,
    source,
  }: { key: string; name: string; source: AttachmentSource },
  run: <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) => Promise<A>,
): DocumentSource =>
  source.kind === "ranged"
    ? {
        kind: "ranged",
        key,
        name,
        size: source.size,
        read: (offset, length, signal) =>
          run(source.read(offset, length), signal),
      }
    : {
        kind: "whole",
        key,
        name,
        read: (signal) => run(source.download, signal),
      };

const subpathOf = (target: OpenTarget) =>
  target.kind === "annotation"
    ? formatAnnotationSubpath({
        page: target.pageIndex === null ? null : target.pageIndex + 1,
        annotation: target.annotationKey,
      })
    : "";

export const layerMobileTargetOpener = Layer.effect(
  TargetOpener,
  Effect.gen(function* () {
    const notifier = yield* Notifier;
    const library = yield* LibrarySource;
    const connection = yield* ReaderConnection;
    const plan = yield* AccountPlan;
    const entry = yield* AccountEntry;
    const cloud = yield* CloudFiles;
    const app = yield* ObsidianApp;
    const bridge = yield* scopedBridge;
    const http = yield* HttpClient.HttpClient;
    const username = library.reads.SourceIdentity({}).pipe(
      Effect.map((identity) =>
        identity.kind === "web-api" ? identity.username : null,
      ),
      Effect.orElseSucceed(() => null),
    );
    const run = <A, E>(effect: Effect.Effect<A, E>, signal: AbortSignal) =>
      bridge.runPromise(effect, { signal });

    const refused = Effect.fnUntraced(function* (
      refusal: OpenRefusal,
      attachment: { key: string; groupID: number | null },
    ) {
      yield* Effect.logDebug("Open refused on Mobile").pipe(
        Effect.annotateLogs({ attachmentKey: attachment.key, ...refusal }),
      );
      const web = itemWebUrl(
        attachment.key,
        attachment.groupID,
        attachment.groupID === null ? yield* username : null,
      );
      yield* notifier.show(
        refusalNotice(refusal, {
          web,
          signIn: () => {
            if (Option.isSome(entry))
              bridge.runAndForget(entry.value.activate(activeDocument.body));
          },
          open: (url) => {
            window.open(url);
          },
        }),
      );
      return { kind: "failed" } satisfies OpenOutcome;
    });

    const open = Effect.fnUntraced(function* (
      target: OpenTarget,
      pane: PaneType | boolean,
    ) {
      const attachment = parseIndexedKey(target.attachmentKey);
      if (attachment === null) return { kind: "unknown" } satisfies OpenOutcome;
      if (Option.isNone(cloud))
        return yield* refused({ kind: "no-cloud" }, attachment);
      if (attachment.groupID !== null)
        return yield* refused({ kind: "group-library" }, attachment);
      if (Option.isSome(plan) && (yield* plan.value.current) === "signed-out")
        return yield* refused({ kind: "signed-out" }, attachment);
      const answer = yield* openCloudFile(cloud.value, attachment.key).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
      if (answer.kind === "unavailable")
        return yield* refused(answer.reason, attachment);
      const state = yield* connection.current;
      if (state.status !== "connected")
        return yield* refused(
          { kind: "reader", status: readerStatus(state, readerInstalled(app)) },
          attachment,
        );
      const subpath = subpathOf(target);
      const reader = yield* Effect.tryPromise({
        try: () =>
          state.api.openSource(
            documentSource(
              {
                key: target.attachmentKey,
                name: answer.name,
                source: answer.source,
              },
              run,
            ),
            { pane, ...(subpath ? { subpath } : {}) },
          ),
        catch: (cause) => ReaderOpenFailed.make({ cause }),
      });
      if (reader === null) return yield* Effect.fail("not-shown" as const);
      return { kind: "reader" } satisfies OpenOutcome;
    });

    return TargetOpener.of({
      open: Effect.fn("TargetOpener.open")(
        (target: OpenTarget, pane: PaneType | boolean) =>
          withOutcome(open(target, pane), {
            success: () => undefined,
            error: () => m.notice_attachment_open_failed(),
          }).pipe(
            recover(
              (cause) =>
                Effect.logWarning("Open failed on Mobile", cause).pipe(
                  Effect.annotateLogs({ attachmentKey: target.attachmentKey }),
                ),
              Effect.succeed<OpenOutcome>({ kind: "failed" }),
            ),
            Effect.provideService(Notifier, notifier),
            withLogCategory("attachment-open"),
          ),
      ),
      follow: Effect.fn("TargetOpener.follow")(() => Effect.succeed(null)),
    });
  }),
).pipe(Layer.provide(layerFileHttpClient));
