import type {
  RenderDiagnostic,
  RenderWarning,
} from "#core/template/render-diagnostic.ts";

import type { PreparedExcerpts } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import { attachmentToTemplateData, formatAnnotationSubpath } from "@zotlit/db";
import type {
  AnnotationFileLinkAnchor,
  AnnotationResolvers,
  Attachment,
  FallibleTemplateLink,
} from "@zotlit/db";
import { attachmentAbsPath, parseAttachmentPath } from "@zotlit/db/path";
import type { AttachmentPathContext } from "@zotlit/db/path";
import {
  refusalOf,
  uncheckedImagesMessage,
} from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import type {
  ZoteroFileRefusal,
  ZoteroFilesRefused,
} from "@zotlit/plugin-services/core/zotero-files/refusal.ts";
import { fileUrlLink } from "@zotlit/plugin-services/obsidian/attachment-import/markdown-link.ts";

export interface PrintedZoteroFiles {
  readonly resolvers: Pick<
    AnnotationResolvers,
    "filePath" | "fileLink" | "annotationImageLink"
  >;
  refused(): ZoteroFilesRefused | undefined;
  withoutPrinting<A>(read: () => A): A;
}

export type PreviewFiles = Pick<
  PrintedZoteroFiles,
  "refused" | "withoutPrinting"
> &
  Pick<PreparedExcerpts, "plannedImages">;

export function previewFileDiagnostics(
  files: PreviewFiles | undefined,
  part: RenderWarning["part"] = "render",
) {
  const diagnostics: RenderDiagnostic[] = [];
  const warnings: RenderWarning[] = [];
  const refused = files?.refused();
  if (refused)
    diagnostics.push({
      code: "zotero-files-refused",
      message: refused.message,
      part,
    });
  const images = files?.plannedImages() ?? [];
  if (images.length > 0)
    warnings.push({
      code: "excerpt-images-unchecked",
      message: uncheckedImagesMessage(images),
      part,
    });
  return { diagnostics, warnings };
}

export function printedZoteroFiles(
  paths: AttachmentPathContext,
  images: Pick<
    PreparedExcerpts,
    "annotationImageLink" | "fileNameAfterDownload" | "refusals"
  >,
): PrintedZoteroFiles {
  const refusals = new Map<string, ZoteroFileRefusal>();
  let printing = true;
  const printPath = (attachment: Attachment): string | null => {
    const name = images.fileNameAfterDownload(attachment.indexedKey);
    const path = attachmentAbsPath(
      name === undefined
        ? attachment
        : { ...attachment, path: `storage:${name}` },
      paths,
    );
    if (printing && path === null && namesLocalFile(attachment))
      refusals.set(attachment.indexedKey, {
        subject: {
          kind: "file",
          key: attachment.indexedKey,
          name: attachmentToTemplateData(attachment).filename ?? attachment.key,
        },
        problem: {
          reason: paths.dataDir === null ? "no-local-files" : "missing",
        },
      });
    return path;
  };
  return {
    resolvers: {
      filePath: printPath,
      fileLink:
        (attachment, anchor) =>
        (...args) =>
          fileLink(printPath(attachment), anchor)(...args),
      annotationImageLink: images.annotationImageLink,
    },
    refused: () => refusalOf([...refusals.values(), ...images.refusals()]),
    withoutPrinting(read) {
      printing = false;
      try {
        return read();
      } finally {
        printing = true;
      }
    },
  };
}

function fileLink(
  path: string | null,
  anchor: AnnotationFileLinkAnchor | undefined,
): FallibleTemplateLink {
  if (path === null) return () => null;
  return fileUrlLink(
    path,
    path.split(/[/\\]/).pop() || "attachment",
    anchor ? formatAnnotationSubpath(anchor) : "",
  );
}

function namesLocalFile(attachment: Attachment): boolean {
  const { kind } = parseAttachmentPath(
    attachment.path,
    attachment.linkMode,
    attachment.key,
  );
  return kind !== "linked-url" && kind !== "unknown";
}
