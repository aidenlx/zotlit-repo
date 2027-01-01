import type { AnnotationRecord } from "#obsidian/annotation-repository/service.ts";

import type { ParsedAnnotationSubpath } from "@zotlit/db";
import type { AttachmentResolution } from "@zotlit/plugin-services/obsidian/attachment-resolver/service.ts";

import type { PdfPageAnnotation } from "./render.ts";

export type MarkLandingMiss =
  | "attachment-pending"
  | "attachment-unknown"
  | "annotations-pending"
  | "annotation-unknown"
  | "annotation-unplaced";

export interface MarkLandingTarget {
  annotationKey: string;
  pageIndex: number;
}

export type MarkLanding =
  | { kind: "drop" }
  | { kind: "page"; reason: MarkLandingMiss }
  | ({ kind: "wait" } & MarkLandingTarget)
  | ({ kind: "select" } & MarkLandingTarget);

export interface MarkLandingInput {
  anchor: ParsedAnnotationSubpath;
  attachment: AttachmentResolution;
  read: boolean;
  records: readonly AnnotationRecord[];
  marks: ReadonlyMap<number, readonly PdfPageAnnotation[]>;
  rendered: ReadonlySet<number>;
}

export function decideMarkLanding({
  anchor,
  attachment,
  read,
  records,
  marks,
  rendered,
}: MarkLandingInput): MarkLanding {
  const annotationKey = anchor.annotation;
  if (annotationKey === null) return { kind: "drop" };
  if (attachment.kind === "pending")
    return { kind: "page", reason: "attachment-pending" };
  if (attachment.kind !== "resolved")
    return { kind: "page", reason: "attachment-unknown" };
  if (!read) return { kind: "page", reason: "annotations-pending" };

  const target = markTarget(marks, annotationKey);
  if (target === null) {
    return {
      kind: "page",
      reason: records.some((record) => record.key === annotationKey)
        ? "annotation-unplaced"
        : "annotation-unknown",
    };
  }
  const { pageIndex } = target;
  return rendered.has(pageIndex)
    ? { kind: "select", annotationKey, pageIndex }
    : { kind: "wait", annotationKey, pageIndex };
}

export function markTarget(
  marks: ReadonlyMap<number, readonly PdfPageAnnotation[]>,
  annotationKey: string,
): { pageIndex: number; left?: number; top?: number } | null {
  let first: PdfPageAnnotation | undefined;
  for (const [pageIndex, annotations] of marks) {
    const mark = annotations.find(
      ({ annotation }) => annotation.key === annotationKey,
    );
    if (mark && mark.position.pageIndex === pageIndex) {
      first = mark;
      break;
    }
  }
  if (!first) return null;
  const { position } = first;
  const { pageIndex } = position;
  if (position.kind === "pdf-ink") {
    const [left, top] = position.paths[0] ?? [];
    return left === undefined || top === undefined
      ? { pageIndex }
      : { pageIndex, left, top };
  }
  const rect = position.rects[0];
  return rect ? { pageIndex, left: rect[0], top: rect[3] } : { pageIndex };
}
