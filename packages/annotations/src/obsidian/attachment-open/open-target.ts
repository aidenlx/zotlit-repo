import type { ObsidianOpenableAttachment } from "#core/attachment-open/resolve.ts";
import type { ReaderOpenFailed } from "#obsidian/pdf-reader/service.ts";
import type { Effect } from "effect";
import { Context } from "effect";
import type { PaneType } from "obsidian";

import { parseAnnotationSubpath } from "@zotlit/db";
import { formatAnnotationSubpath } from "@zotlit/db/domain";
import type { Ranges } from "@zotlit/plugin-kernel/match-snippet.ts";
import type { DurableAnchor, PdfLocator } from "@zotlit/shared/anchor";
import { wholePage } from "@zotlit/shared/anchor";
import {
  formatAnchorSubpath,
  parseAnchorSubpath,
} from "@zotlit/shared/anchor-link";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";
import {
  annotationOpenUri,
  attachmentOpenUri,
  parsePdfOpenUri,
  pdfOpenUri,
  pdfPageOpenUri,
} from "@zotlit/zotero-types/uri";

/** What a device shows in place of a PDF that it cannot get. */
export interface PassageText {
  readonly text: string;
  readonly ranges: Ranges;
  /** Localized display text, such as "p. 12", not the raw page label. */
  readonly page: string;
}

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
      /** An empty `exact` means the whole page. */
      readonly anchor: DurableAnchor<PdfLocator>;
      readonly passage?: PassageText;
    };

export type PageTarget = Extract<OpenTarget, { readonly kind: "page" }>;

export type OpenOutcome =
  | { kind: "reader" }
  | { kind: "passage" }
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
    /** Of these PDFs, the ones that the library names no synced file for, so that this device cannot get them. Empty on the desktop and when the read fails. */
    withoutFile(
      attachmentKeys: readonly string[],
    ): Effect.Effect<ReadonlySet<string>>;
  }
>()("zotlit/attachment-open/TargetOpener") {}

export class PdfTargetReader extends Context.Service<
  PdfTargetReader,
  TargetReader<ReaderOpenFailed>
>()("zotlit/annotations/PdfTargetReader") {}

export function subpathOf(target: OpenTarget): string {
  switch (target.kind) {
    case "attachment":
      return "";
    case "annotation":
      return formatAnnotationSubpath({
        page: target.pageIndex === null ? null : target.pageIndex + 1,
        annotation: target.annotationKey,
      });
    case "page":
      return formatAnchorSubpath(target.anchor);
  }
}

export function zoteroUri(target: OpenTarget): string | null {
  const attachment = parseIndexedKey(target.attachmentKey);
  if (!attachment) return null;
  if (target.kind === "attachment")
    return attachmentOpenUri(attachment.key, attachment.groupID);
  if (target.kind === "page")
    return pdfPageOpenUri(
      attachment.key,
      attachment.groupID,
      target.anchor.hint.pageIndex + 1,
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

/** Zotero reads only `page` of it, and opens the page. */
export function passageUri(
  attachmentKey: string,
  anchor: DurableAnchor<PdfLocator>,
): string | null {
  const attachment = parseIndexedKey(attachmentKey);
  return (
    attachment &&
    pdfOpenUri(
      attachment.key,
      attachment.groupID,
      formatAnchorSubpath(anchor).slice(1),
    )
  );
}

export function passageUriOf(
  attachmentKey: string,
  subpath: string,
): string | null {
  const anchor = parseAnchorSubpath(subpath);
  return anchor && passageUri(attachmentKey, anchor);
}

export function passageOrPageUri(
  attachmentKey: string,
  subpath: string,
): string | null {
  const passage = passageUriOf(attachmentKey, subpath);
  if (passage !== null) return passage;
  const { page } = parseAnnotationSubpath(subpath);
  return page === null
    ? null
    : zoteroUri({ kind: "page", attachmentKey, anchor: wholePage(page - 1) });
}

export function parsePassageUri(url: string): PageTarget | null {
  const link = parsePdfOpenUri(url);
  const anchor = link && parseAnchorSubpath(link.params);
  return (
    anchor && {
      kind: "page",
      attachmentKey: formatIndexedKey(link.key, link.groupID),
      anchor,
    }
  );
}
