import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";
import type {
  OpenOutcome,
  OpenTarget,
  TargetReader,
} from "#obsidian/attachment-open/open-target.ts";
import type { Duration } from "effect";
import { Effect, FileSystem, Layer, Schema } from "effect";
import { fileURLToPath } from "node:url";
import type { PaneType } from "obsidian";

import { formatAnnotationSubpath } from "@zotlit/db/domain";
import { Notifier, withOutcome } from "@zotlit/obsidian-kit/notifier.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { VaultDisk } from "@zotlit/obsidian-kit/obsidian-vault-disk.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { AttachmentResolver } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";
import { parseAnnotationOpenUri } from "@zotlit/zotero-types/uri";

import { filename, obsidianOpenPath } from "#core/attachment-open/resolve.ts";
import {
  TargetOpener,
  zoteroUri,
} from "#obsidian/attachment-open/open-target.ts";

export class SystemOpenFailed extends Schema.TaggedError<
  SystemOpenFailed,
  { readonly brand: unique symbol }
>()("SystemOpenFailed", {
  url: Schema.String,
  cause: Schema.Defect(),
}) {}

class InvalidFileUrl extends Schema.TaggedError<
  InvalidFileUrl,
  { readonly brand: unique symbol }
>()("InvalidFileUrl", { cause: Schema.Defect() }) {}

export type NativeOpener = (url: string) => void;

export interface TargetOpenerPorts<R, E> {
  readonly reader: Effect.Effect<TargetReader<E>, never, R>;
  readonly native: NativeOpener;
  readonly indexWait?: Duration.Input;
}

interface Claim {
  readonly attachment: ObsidianOpenableAttachment;
  readonly fallback: string | null;
}

function subpathOf(target: OpenTarget): string {
  switch (target.kind) {
    case "attachment":
      return "";
    case "annotation":
      return formatAnnotationSubpath({
        page: target.pageIndex === null ? null : target.pageIndex + 1,
        annotation: target.annotationKey,
      });
    case "page": {
      const { pageIndex, quote, before } = target;
      const page = String(pageIndex + 1);
      return `#${new URLSearchParams({ page, quote, before }).toString()}`;
    }
  }
}

const PAGE_NUMBER_RE = /^[1-9]\d*$/;

export function layerTargetOpener<R, E>({
  reader: makeReader,
  native,
  indexWait = "5 seconds",
}: TargetOpenerPorts<R, E>): Layer.Layer<
  TargetOpener,
  never,
  | R
  | AttachmentResolver
  | PluginSettings
  | Notifier
  | ObsidianEnv
  | VaultDisk
  | FileSystem.FileSystem
> {
  return Layer.effect(
    TargetOpener,
    Effect.gen(function* () {
      const attachments = yield* AttachmentResolver;
      const settings = yield* PluginSettings;
      const notifier = yield* Notifier;
      const { os } = yield* ObsidianEnv;
      const { basePath } = yield* VaultDisk;
      const fs = yield* FileSystem.FileSystem;
      const reader = yield* makeReader;

      const openable = (
        file: { attachmentKey: string; absolutePath: string },
        subpath: string,
      ): ObsidianOpenableAttachment => ({
        indexedKey: file.attachmentKey,
        label: filename(file.absolutePath),
        openPath: obsidianOpenPath(file.absolutePath, basePath, os),
        absolutePath: file.absolutePath,
        ...(subpath ? { subpath } : {}),
      });

      const opensAnnotations = Effect.map(
        settings.current,
        (current) =>
          current["reader.open-file-links"] &&
          current["reader.open-annotation-links"],
      );

      const toZotero = (url: string) =>
        Effect.try({
          try: () => native(url),
          catch: (cause) => SystemOpenFailed.make({ url, cause }),
        }).pipe(Effect.as<OpenOutcome>({ kind: "zotero", url }));

      /** Zotero shows nothing for a link to an attachment whose file is gone. */
      const whenPresent = Effect.fnUntraced(function* <E>(
        absolutePath: string,
        open: Effect.Effect<OpenOutcome, E>,
      ) {
        const present = yield* fs
          .exists(absolutePath)
          .pipe(Effect.orElseSucceed(() => true));
        if (present) return yield* open;
        yield* notifier.show(m.notice_attachment_file_missing());
        return { kind: "file-missing" } satisfies OpenOutcome;
      });

      const read = Effect.fnUntraced(function* (
        attachment: ObsidianOpenableAttachment,
        {
          pane,
          fallback,
        }: { pane: PaneType | boolean; fallback: string | null },
      ) {
        const outcome = yield* reader.open(attachment, pane);
        if (outcome === "opened")
          return { kind: "reader" } satisfies OpenOutcome;
        if (fallback === null) {
          yield* notifier.show(m.notice_attachment_open_failed());
          return { kind: "failed" } satisfies OpenOutcome;
        }
        yield* Effect.logDebug(
          "Target handed to Zotero: the reader found no file",
        ).pipe(Effect.annotateLogs({ attachmentKey: attachment.indexedKey }));
        return yield* toZotero(fallback);
      });

      const reported = <E, R>(open: Effect.Effect<OpenOutcome, E, R>) =>
        withOutcome(open, {
          success: () => undefined,
          error: () => m.notice_attachment_open_failed(),
        }).pipe(
          recover(
            () => Effect.void,
            Effect.succeed<OpenOutcome>({ kind: "failed" }),
          ),
          Effect.provideService(Notifier, notifier),
        );

      const lookup = Effect.fnUntraced(function* (attachmentKey: string) {
        const found = yield* attachments.lookup(attachmentKey, {
          wait: indexWait,
        });
        if (found.kind === "pending")
          yield* Effect.logDebug("Target gave up on the Attachment index").pipe(
            Effect.annotateLogs({ attachmentKey }),
          );
        return found;
      });

      const followFile = Effect.fnUntraced(function* (
        parsed: URL,
      ): Effect.fn.Return<Claim | null> {
        const absolutePath = yield* Effect.try({
          try: () => fileURLToPath(parsed),
          catch: (cause) => InvalidFileUrl.make({ cause }),
        }).pipe(Effect.orElseSucceed(() => null));
        if (absolutePath === null) return null;
        const resolution = yield* attachments.resolve(absolutePath);
        if (resolution.kind !== "resolved" || !resolution.openable) return null;
        return {
          attachment: openable(
            { attachmentKey: resolution.attachmentKey, absolutePath },
            parsed.hash,
          ),
          fallback: null,
        };
      });

      const followDurable = Effect.fnUntraced(function* (
        url: string,
      ): Effect.fn.Return<Claim | null> {
        const link = parseAnnotationOpenUri(url);
        if (link === null) return null;
        if (!(yield* opensAnnotations)) {
          yield* Effect.logDebug("Durable Annotation Link left to Zotero").pipe(
            Effect.annotateLogs({
              attachmentKey: link.attachmentKey,
              groupID: link.groupID,
              reason: "settings",
            }),
          );
          return null;
        }
        const attachment = yield* attachments.lookup(
          formatIndexedKey(link.attachmentKey, link.groupID),
        );
        if (attachment.kind !== "resolved" || !attachment.openable) {
          yield* Effect.logDebug("Durable Annotation Link left to Zotero").pipe(
            Effect.annotateLogs({
              attachmentKey: link.attachmentKey,
              groupID: link.groupID,
              reason:
                attachment.kind === "resolved"
                  ? "not-openable"
                  : attachment.kind,
            }),
          );
          return null;
        }
        const page =
          link.pageLabel !== null && PAGE_NUMBER_RE.test(link.pageLabel)
            ? Number(link.pageLabel)
            : null;
        return {
          attachment: openable(
            attachment,
            formatAnnotationSubpath({
              page,
              annotation: formatIndexedKey(link.annotationKey, link.groupID),
            }),
          ),
          fallback: url,
        };
      });

      return TargetOpener.of({
        open: Effect.fn("TargetOpener.open")(function* (
          target: OpenTarget,
          pane: PaneType | boolean,
        ) {
          const uri = zoteroUri(target);
          if (uri === null) {
            yield* Effect.logWarning("Target names no Zotero object").pipe(
              Effect.annotateLogs({ attachmentKey: target.attachmentKey }),
            );
            return { kind: "unknown" } satisfies OpenOutcome;
          }
          const inZotero = (reason: string) =>
            Effect.logDebug("Target handed to Zotero").pipe(
              Effect.annotateLogs({
                attachmentKey: target.attachmentKey,
                reason,
              }),
              Effect.andThen(toZotero(uri)),
            );
          const attachment = yield* lookup(target.attachmentKey);
          if (attachment.kind !== "resolved")
            return yield* inZotero(attachment.kind);
          return yield* whenPresent(
            attachment.absolutePath,
            Effect.gen(function* () {
              if (target.kind === "annotation" && !(yield* opensAnnotations))
                return yield* inZotero("settings");
              if (!attachment.openable) return yield* inZotero("not-openable");
              return yield* read(openable(attachment, subpathOf(target)), {
                pane,
                fallback: uri,
              });
            }),
          );
        }, reported),

        follow: Effect.fn("TargetOpener.follow")(
          function* (url: string, _pane: PaneType | boolean) {
            if (!URL.canParse(url)) return null;
            const parsed = new URL(url);
            if (parsed.protocol === "file:") return yield* followFile(parsed);
            if (parsed.protocol === "zotero:") return yield* followDurable(url);
            return null;
          },
          (claim, _url, pane) =>
            Effect.map(claim, (claimed) =>
              claimed === null
                ? null
                : reported(
                    whenPresent(
                      claimed.attachment.absolutePath,
                      read(claimed.attachment, {
                        pane,
                        fallback: claimed.fallback,
                      }),
                    ),
                  ).pipe(
                    Effect.withSpan("TargetOpener.follow.open"),
                    withLogCategory("attachment-open"),
                  ),
            ),
          withLogCategory("attachment-open"),
        ),
      });
    }),
  );
}
