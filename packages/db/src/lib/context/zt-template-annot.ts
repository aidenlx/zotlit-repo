import type { AnnotationFileLinkAnchor } from "#lib/zt-annot-anchor.ts";
import type { Annotation, ResolvedAnnotationTypeName } from "#lib/zt-annot.ts";
import type { AnnotationColorName } from "#lib/zt-color.ts";
import type { ItemTag, TemplateTag } from "#lib/zt-tag.ts";

import { annotationOpenUri } from "@zotlit/zotero-types/uri";

import { emptyToNull } from "./normalize.ts";
import type { TemplateAttachment } from "./zt-template-attach.ts";
import type {
  FallibleTemplateLink,
  TemplateLink,
  TemplateParentItemData,
} from "./zt-template-item.ts";

import { defineToString } from "#lib/to-string.ts";
import { markupToMarkdown, markupToPlainText } from "#lib/zt-annot-markup.ts";
import { annotationTypeToName } from "#lib/zt-annot.ts";
import { annotationColorToName } from "#lib/zt-color.ts";
import { toTemplateTag } from "#lib/zt-tag.ts";
import { withRemovedFields } from "#template-data/removed-fields.ts";

export interface TemplateAnnotationBaseData {
  /** Zotero item key of the annotation. */
  key: string;
  /** {@link key} for the personal library, `KEYgGROUPID` for a group library. */
  indexedKey: string;
  /** Group library ID; `null` for the personal library. */
  groupID: number | null;
  /**
   * Annotation kind: `"highlight"`, `"note"`, `"image"`, `"ink"`,
   * `"underline"`, or `"text"`; `"unknown"` for a type Zotero added after this
   * release.
   */
  type: ResolvedAnnotationTypeName;
  /**
   * The highlighted or underlined excerpt as Markdown, with the bold, italic,
   * subscript and superscript of Zotero, `&lt;` for a `<` that Markdown can
   * read as a tag, and `\$` for a `$` outside code and links; `null` when the
   * type carries none.
   */
  text: string | null;
  /**
   * The comment as Markdown, with the bold, italic, subscript and superscript
   * of Zotero; `null` when there is no comment.
   */
  comment: string | null;
  /**
   * The comment as Zotero stores it: plain text with `\n` line breaks, in which
   * only the pairs `<b>`, `<i>`, `<sub>` and `<sup>` are tags; `null` when there
   * is no comment. For Markdown use {@link comment}.
   */
  commentHtml: string | null;
  /** Hex color, e.g. `"#ffd400"`. */
  colorHex: string | null;
  /**
   * Zotero palette name — `"yellow"`, `"red"`, `"green"`, `"blue"`,
   * `"purple"`, `"magenta"`, `"orange"`, `"gray"`, or `"plum"`; `null` when
   * {@link colorHex} is absent or holds a custom color outside the palette.
   */
  colorName: AnnotationColorName | null;
  /** Page label as the document itself shows it, e.g. `"42"`, `"iv"`. */
  pageLabel: string | null;
  /**
   * 1-based page number derived from the PDF position (`pageIndex + 1`); `null`
   * for annotations with no page index (EPUB / snapshot). Unlike
   * {@link pageLabel} this ignores the document's own page labelling.
   */
  page: number | null;
  /** Annotation author as stored on the annotation row; `null` when the row records none. */
  authorName: string | null;
  /** Whether Zotero marks the annotation as external. */
  isExternal: boolean;
  /** When the annotation was created. Second precision, like an item's timestamps. */
  dateAdded: Temporal.Instant;
  /** When the annotation was last modified; same precision as {@link dateAdded}. */
  dateModified: Temporal.Instant;
  /** Tags applied to this annotation. */
  tags: readonly TemplateTag[];
}

/**
 * One annotation with its app-layer links resolved: an entry of
 * `zt.annotations` on the note root, and the base of the single-annotation
 * root {@link AnnotationTemplateContext}.
 */
export interface TemplateAnnotation extends TemplateAnnotationBaseData {
  /**
   * Markdown link to the excerpt image, or `null` for annotation types with no
   * cached excerpt image (everything but `image` and `ink`), which resolves
   * empty. Call it to render and pipe it through the `embed` filter (or prefix
   * `!` yourself) for an Obsidian embed. It links the
   * image in the vault, formatted per the vault's wikilink preference, or, when
   * the setting "Zotero images in notes" links images, the `file://` URI of the
   * image on this computer. A device that cannot give the image does not write a
   * note that prints it. Pass `alias` to override the display text (defaults to
   * the image filename). Computed at the app layer.
   *
   * @ztFilter img_link
   * @ztInert
   * @example
   * ```liquid
   * {% for annot in zt.annotations %}{{ annot | img_link | embed }}{% endfor %}
   * ```
   */
  imgLink: TemplateLink | null;
  /**
   * Deprecated: use {@link backlink}. The link holds the file path on the
   * computer that rendered it, so it opens nothing on another computer or
   * after the Zotero storage folder moves. It stays available for the current
   * release line.
   *
   * Markdown link to the parent attachment file, anchored to this annotation's
   * {@link page} and to the annotation itself
   * (`#page=N&zt-annotation=<indexedKey>`), so ZotLit's reader lands on its
   * Annotation Mark and every other reader lands on the page; `null` for a path
   * that is not valid. A device that cannot tell where the file is does not
   * write a note that uses it. Call it to render — pass `alias`/`subpath` to
   * override the display text or the `#`-fragment. Computed at the app layer.
   *
   * @ztFilter file_link
   */
  fileLink: FallibleTemplateLink;
  /**
   * The durable link to this annotation: Zotero's own open link, naming the
   * attachment and the annotation by their Zotero keys, with the printed page
   * label (`zotero://open/library/items/<attachmentKey>?annotation=<key>&page=<pageLabel>`;
   * `groups/<groupID>` in place of `library` for a group library). It is a bare
   * URL: wrap it in a Markdown link, as the default annotation template does
   * with the page label. Clicked in Obsidian, it opens the PDF in Obsidian's reader on the
   * annotation when this computer holds the file.
   * Computed at the app layer.
   */
  backlink: string;

  /**
   * Parent literature item; shared across annotations from the same item.
   * `null` for an annotation on a standalone attachment (a file with no
   * parent bibliographic item).
   *
   * Its `collections` are populated when the annotation renders as part of a
   * note; see {@link TemplateParentItemData} for the standalone case.
   */
  parentItem: TemplateParentItemData | null;
  /** Source attachment; shared across annotations from the same attachment. */
  parentAttachment: TemplateAttachment;
}

/**
 * The `zt` root of the `annotation` template: one annotation
 * ({@link TemplateAnnotation}) plus {@link citation}. Entries of
 * `zt.annotations` on the note root carry no citation — only the
 * single-annotation render resolves one.
 */
export interface AnnotationTemplateContext extends TemplateAnnotation {
  /**
   * Page-pinned citation of {@link TemplateAnnotation.parentItem}, rendered
   * through the citation template (`zotlit-citation.md`) with this
   * annotation's {@link pageLabel} as locator and the `main` variant; `null`
   * when there is no parent item or it carries no citation key.
   * Computed at the app layer.
   */
  citation: string | null;
}

export function withAnnotationCitation(
  data: TemplateAnnotation,
  renderCitation: (this: void) => string | null,
): AnnotationTemplateContext {
  return Object.defineProperty(data, "citation", {
    enumerable: true,
    get: renderCitation,
  }) as AnnotationTemplateContext;
}

export function annotationMarkupFields({
  text,
  comment,
}: Pick<Annotation, "text" | "comment">): Pick<
  TemplateAnnotationBaseData,
  "text" | "comment" | "commentHtml"
> {
  return {
    text: text ? emptyToNull(markupToMarkdown(text, { math: false })) : null,
    comment: comment ? emptyToNull(markupToMarkdown(comment)) : null,
    commentHtml: emptyToNull(comment),
  };
}

export interface AnnotationPlainText {
  readonly text: string | null;
  readonly comment: string | null;
}

export function annotationPlainText({
  text,
  comment,
}: Pick<Annotation, "text" | "comment">): AnnotationPlainText {
  return {
    text: text && markupToPlainText(text),
    comment: comment && markupToPlainText(comment),
  };
}

function annotationToTemplateBaseData(
  annotation: Annotation,
  tags: readonly ItemTag[],
): TemplateAnnotationBaseData {
  const pageIndex = annotation.position.pageIndex;
  return {
    key: annotation.key,
    indexedKey: annotation.indexedKey,
    groupID: annotation.groupID,
    type: annotationTypeToName(annotation.type),
    ...annotationMarkupFields(annotation),
    colorHex: annotation.color,
    colorName: annotationColorToName(annotation.color),
    pageLabel: emptyToNull(annotation.pageLabel),
    page: typeof pageIndex === "number" ? pageIndex + 1 : null,
    authorName: emptyToNull(annotation.authorName),
    isExternal: annotation.isExternal,
    dateAdded: annotation.dateAdded,
    dateModified: annotation.dateModified,
    tags: tags.map(toTemplateTag),
  };
}

export interface AnnotationTemplateDataInput {
  annotation: Annotation;
  tags: readonly ItemTag[];
  getParentAttachment(this: void): TemplateAttachment;
  getParentItem(this: void): TemplateParentItemData | null;
  annotationImageLink: (annotation: Annotation) => TemplateLink | null;
  fileLink: (anchor?: AnnotationFileLinkAnchor) => FallibleTemplateLink;
}

export function annotationToTemplateData({
  annotation,
  tags,
  getParentAttachment,
  getParentItem,
  annotationImageLink,
  fileLink,
}: AnnotationTemplateDataInput): TemplateAnnotation {
  const baseData = annotationToTemplateBaseData(annotation, tags);
  return defineToString(
    withRemovedFields({
      ...baseData,
      get backlink() {
        return annotationOpenUri({
          attachmentKey: getParentAttachment().key,
          annotationKey: annotation.key,
          pageLabel: annotation.pageLabel,
          groupID: annotation.groupID,
        });
      },
      imgLink: annotationImageLink(annotation),
      fileLink: fileLink(
        baseData.page === null
          ? undefined
          : { page: baseData.page, annotation: baseData.indexedKey },
      ),
      get parentItem() {
        return getParentItem();
      },
      get parentAttachment() {
        return getParentAttachment();
      },
    }),
    function () {
      return this.text ?? this.comment ?? this.type;
    },
  );
}
