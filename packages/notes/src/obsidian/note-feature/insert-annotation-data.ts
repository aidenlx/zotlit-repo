// The annotation template's data for one captured card, read lazily by the render.

import type { AnnotationRecord } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import { annotationColorToName, annotationMarkupFields } from "@zotlit/db";
import type {
  AnnotationParent,
  FallibleTemplateLink,
  TemplateLink,
} from "@zotlit/db";
import { TemplateError } from "@zotlit/templates/facade";

/**
 * The template data of `annotation`, the captured card. Each date and fact
 * the card's source may omit throws a {@link TemplateError} only when a
 * template reads it, and `citation` renders only when read.
 */
export function annotationInsertData(options: {
  annotation: AnnotationRecord;
  /** The Annotation's own key, without its group prefix. */
  key: string;
  libraryID: number;
  page: number | null;
  imgLink: TemplateLink | null;
  fileLink: FallibleTemplateLink;
  backlink: string;
  parent: Pick<AnnotationParent, "parentItem" | "tplAttachment">;
  citation: () => string | null;
}) {
  const { annotation: a, parent } = options;
  const metadata = a.templateMetadata;
  return {
    key: options.key,
    indexedKey: a.key,
    libraryID: options.libraryID,
    type: a.type,
    ...annotationMarkupFields(a),
    colorHex: a.color,
    colorName: annotationColorToName(a.color),
    pageLabel: a.pageLabel,
    page: options.page,
    authorName: metadata?.authorName ?? null,
    get isExternal() {
      return requireFact(metadata?.isExternal, "isExternal");
    },
    get dateAdded() {
      return Temporal.Instant.from(
        requireFact(metadata?.dateAdded, "dateAdded"),
      );
    },
    get dateModified() {
      return Temporal.Instant.from(
        requireFact(metadata?.dateModified, "dateModified"),
      );
    },
    tags: a.tags.map((name) => ({
      name,
      type: metadata?.tags?.find((tag) => tag.name === name)?.type ?? "unknown",
      toString: () => name,
    })),
    imgLink: options.imgLink,
    fileLink: options.fileLink,
    backlink: options.backlink,
    parentItem: parent.parentItem,
    parentAttachment: parent.tplAttachment,
    get citation() {
      return options.citation();
    },
    toString() {
      return this.text ?? this.comment ?? this.type;
    },
  };
}

function requireFact<T>(value: T | null | undefined, field: string): T {
  if (value == null)
    throw new TemplateError(
      `Annotation source did not supply ${field}`,
      "annotation",
    );
  return value;
}
