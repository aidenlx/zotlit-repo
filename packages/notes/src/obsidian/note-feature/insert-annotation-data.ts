import type { AnnotationRecord } from "@zotlit/annotations/obsidian/annotation-repository/service.ts";
import type {
  AnnotationParent,
  AnnotationTemplateContext,
  FallibleTemplateLink,
  TemplateLink,
} from "@zotlit/db";
import { annotationMarkupFields } from "@zotlit/db";
import { annotationColorToName } from "@zotlit/db/domain";
import { withRemovedFields } from "@zotlit/db/template-data";
import { TemplateError } from "@zotlit/templates/facade";

export function annotationInsertData(options: {
  annotation: AnnotationRecord;
  key: string;
  groupID: number | null;
  page: number | null;
  imgLink: TemplateLink | null;
  fileLink: FallibleTemplateLink;
  backlink: string;
  parent: Pick<AnnotationParent, "parentItem" | "tplAttachment">;
  citation: () => string | null;
}): AnnotationTemplateContext {
  const { annotation: a, parent } = options;
  const metadata = a.templateMetadata;
  return withRemovedFields<AnnotationTemplateContext & { toString(): string }>({
    key: options.key,
    indexedKey: a.key,
    groupID: options.groupID,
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
  });
}

function requireFact<T>(value: T | null | undefined, field: string): T {
  if (value == null)
    throw new TemplateError(
      `Annotation source did not supply ${field}`,
      "annotation",
    );
  return value;
}
