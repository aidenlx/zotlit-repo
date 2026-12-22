import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";
import type { ReaderOpenFailed } from "#obsidian/pdf-reader/service.ts";
import type { Effect } from "effect";
import { Context } from "effect";
import type { PaneType } from "obsidian";

import { parseIndexedKey } from "@zotlit/zotero-types/keys";
import {
  annotationOpenUri,
  attachmentOpenUri,
  pdfPageOpenUri,
} from "@zotlit/zotero-types/uri";

export type OpenTarget =
  | { readonly kind: "attachment"; readonly attachmentKey: string }
  | {
      readonly kind: "annotation";
      readonly attachmentKey: string;
      readonly annotationKey: string;
      readonly pageIndex: number | null;
      readonly pageLabel: string | null;
    }
  | {
      readonly kind: "page";
      readonly attachmentKey: string;
      readonly pageIndex: number;
      /** The words that the Reader marks on the page. */
      readonly quote: string;
      /** The text in front of the quote, for a page that has the quote two times. */
      readonly before: string;
    };

export type OpenOutcome =
  | { kind: "reader" }
  | { kind: "zotero"; url: string }
  | { kind: "file-missing" }
  | { kind: "unknown" }
  | { kind: "failed" };

export type ReaderOutcome = "opened" | "file-missing";

export interface TargetReader<E = never> {
  open(
    attachment: ObsidianOpenableAttachment,
    pane: PaneType | boolean,
  ): Effect.Effect<ReaderOutcome, E>;
}

export class TargetOpener extends Context.Service<
  TargetOpener,
  {
    open(
      target: OpenTarget,
      pane: PaneType | boolean,
    ): Effect.Effect<OpenOutcome>;
    follow(
      url: string,
      pane: PaneType | boolean,
    ): Effect.Effect<Effect.Effect<OpenOutcome> | null>;
  }
>()("zotlit/attachment-open/TargetOpener") {}

export class PdfTargetReader extends Context.Service<
  PdfTargetReader,
  TargetReader<ReaderOpenFailed>
>()("zotlit/annotations/PdfTargetReader") {}

export function zoteroUri(target: OpenTarget): string | null {
  const attachment = parseIndexedKey(target.attachmentKey);
  if (!attachment) return null;
  if (target.kind === "attachment")
    return attachmentOpenUri(attachment.key, attachment.groupID);
  if (target.kind === "page")
    return pdfPageOpenUri(
      attachment.key,
      attachment.groupID,
      target.pageIndex + 1,
    );
  const annotation = parseIndexedKey(target.annotationKey);
  if (!annotation) return null;
  return annotationOpenUri({
    attachmentKey: attachment.key,
    annotationKey: annotation.key,
    pageLabel: target.pageLabel,
    groupID: attachment.groupID,
  });
}
