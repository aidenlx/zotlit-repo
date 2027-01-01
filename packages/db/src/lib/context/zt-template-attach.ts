import type { Attachment, AttachmentPath } from "#lib/zt-attach.ts";

import { readerUri } from "@zotlit/protocol";
import { escapeLinkText } from "@zotlit/shared/passage-label";
import { attachmentOpenUri } from "@zotlit/zotero-types/uri";

import { emptyToNull } from "./normalize.ts";
import type { FallibleTemplateLink } from "./zt-template-item.ts";

import { defineToString } from "#lib/to-string.ts";
import { linkModeToName, parseAttachmentPath } from "#lib/zt-attach.ts";

/**
 * Attachment data in the v2 template vocabulary. Exposed on `zt.attachments`
 * and as `parentAttachment` on each annotation.
 */
export interface TemplateAttachment {
  /** Zotero item key of the attachment. */
  key: string;
  /** {@link key} for the personal library, `KEYgGROUPID` for a group library. */
  indexedKey: string;
  /** Filename resolved from the attachment path; null for URL / unknown links. */
  filename: string | null;
  /** MIME type, e.g. `"application/pdf"`. */
  contentType: string | null;
  /**
   * Resolved link mode — `"imported_file"`, `"imported_url"`,
   * `"linked_file"`, `"linked_url"`, or `"embedded_image"`; `"unknown"` when
   * the raw mode is null or unrecognized.
   */
  linkMode: string;
  /** Zotero deep link to open this attachment in the reader (`zotero://open/...`). */
  backlink: string;
  /** Absolute path to the attachment file on this computer; `null` for URL links and unparseable paths. A device that cannot tell where the file is, such as one without the Zotero data folder, does not write a note that uses it. Computed at the app layer. */
  filePath: string | null;
  /**
   * Markdown link to the attachment file on this computer. A device that
   * cannot tell where the file is, such as one without the Zotero data folder,
   * does not write a note that uses it. In Liquid it renders on
   * plain access (`{{ a.fileLink }}`); pipe the attachment itself through the
   * `file_link` filter to override the alias or subpath. In Eta call it —
   * `<%= a.fileLink() %>` — passing `alias` to override the display text
   * (defaults to the filename) and `subpath` to append a `#`-fragment. `null`
   * for URL links and unparseable paths. Computed at the app layer.
   *
   * @ztFilter file_link
   */
  fileLink: FallibleTemplateLink;
  /**
   * Markdown link that opens this attachment: a PDF in ZotLit Reader on any
   * device that syncs the library, any other file in Zotero on a computer.
   * The link is the same on every device. In Liquid it renders on plain access
   * (`{{ a.readerLink }}`); pipe the attachment itself through the
   * `reader_link` filter to override the display text. In Eta call it —
   * `<%= a.readerLink() %>` — passing `alias` to override the display text
   * (defaults to the filename). `null` when {@link filename} is.
   *
   * @ztFilter reader_link
   */
  readerLink: (alias?: string) => string | null;
}

export function attachmentToTemplateData(
  attachment: Attachment,
): Omit<TemplateAttachment, "filePath" | "fileLink"> {
  const filename = attachmentFilename(
    parseAttachmentPath(attachment.path, attachment.linkMode, attachment.key),
  );
  return {
    key: attachment.key,
    indexedKey: attachment.indexedKey,
    filename,
    contentType: emptyToNull(attachment.contentType),
    linkMode:
      attachment.linkMode == null
        ? "unknown"
        : linkModeToName(attachment.linkMode),
    backlink: attachmentOpenUri(attachment.key, attachment.groupID),
    readerLink: (alias) =>
      filename === null
        ? null
        : `[${alias ?? escapeLinkText(filename)}](${readerUri(attachment.key, attachment.groupID)})`,
  };
}

export function withAttachmentPreview(
  attachment: TemplateAttachment,
): TemplateAttachment {
  return defineToString(attachment, function () {
    return this.filename ?? this.key;
  });
}

export function resolveTemplateAttachment(
  attachment: Attachment,
  resolvers: {
    filePath: (attachment: Attachment) => string | null;
    fileLink: (attachment: Attachment) => FallibleTemplateLink;
  },
): TemplateAttachment {
  return withAttachmentPreview({
    ...attachmentToTemplateData(attachment),
    get filePath() {
      return resolvers.filePath(attachment);
    },
    fileLink: resolvers.fileLink(attachment),
  });
}

function attachmentFilename(path: AttachmentPath): string | null {
  switch (path.kind) {
    case "storage":
      return path.filename;
    case "linked-absolute":
      return basename(path.path);
    case "linked-base":
      return basename(path.relative);
    case "linked-url":
    case "unknown":
      return null;
  }
}

function basename(p: string): string | null {
  return p.split(/[/\\]/).pop() || null;
}
