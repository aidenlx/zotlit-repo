export { hydrationReadBytes } from "./queries/hydration-bytes.ts";
export type { ZoteroDatabase, ZoteroWriteDatabase } from "./client/database.ts";
export { getLibraries, type Library } from "./queries/libraries.ts";
export {
  changedItemsSince,
  type ItemChangeMark,
} from "./queries/item-changes.ts";
export {
  getItemsByID,
  getItemTypeByKey,
  getItemsByKey,
  getWorkLabelSources,
  itemHydrationSizes,
  type Creator,
  type Item,
} from "./queries/items.ts";
export {
  getSearchHitItems,
  type SearchHitItem,
} from "./queries/search-hit-items.ts";
export { isChildItemFields } from "./lib/item-types.ts";
export { resolveVenue, type ItemBaseFields } from "./lib/zt-venue.ts";
export { itemToCsl, type CslItemData } from "./lib/zt-csl-item.ts";
export {
  getAccountUserID,
  getZoteroDatabaseIdentity,
  getZoteroIdentity,
  type ZoteroDatabaseIdentity,
} from "./queries/account.ts";
export { readDatabaseLayout } from "./layout/index.ts";
export {
  getSchemaVersions,
  SUPPORTED_SCHEMA_VERSIONS,
  type ZoteroSchemaVersions,
} from "./queries/schema-version.ts";
export {
  getItemDisplayRefByID,
  getItemDisplayRefsByIDs,
  type ItemRef,
} from "./queries/item-ref.ts";
export {
  ANNOTATION_ANCHOR_KEY,
  ATTACHMENT_ANCHOR_KEY,
  formatAnnotationFragment,
  formatAnnotationSubpath,
  parseAnnotationSubpath,
  type AnnotationFileLinkAnchor,
  type ParsedAnnotationSubpath,
} from "./lib/zt-annot-anchor.ts";
export {
  resolveIndexedKeyLibraries,
  resolveIndexedKeyLibraryIn,
} from "./lib/zt-key.ts";
export { USER_LIBRARY_ID } from "./lib/constants.ts";
export {
  getAnnotationLockFacts,
  getAnnotationsByKey,
  getAnnotationParentKeys,
  getAnnotationsByParent,
  getReaderTargetKeys,
  type AnnotationLockFacts,
} from "./queries/annotations.ts";
export {
  getAttachmentByItemId,
  getAttachmentFile,
  getAttachmentPathPage,
  getAttachmentByKey,
  getAttachmentsByKey,
  getAttachmentsByParents,
  type AttachmentPathEntry,
} from "./queries/attachments.ts";
export {
  getChildNotesByParentIDs,
  getNotesByKey,
  getNoteRefsByItemIDs,
  type ChildNote,
  type Note,
} from "./queries/notes.ts";
export {
  getCitekeyWindow,
  getLastItemID,
  type LibraryCitekey,
} from "./queries/citekey.ts";
export {
  getAllTagNames,
  getLibraryTagNames,
  getItemTags,
} from "./queries/tags.ts";
export { getRelatedKeysByItemID } from "./queries/item-relations.ts";
export {
  getItemCollections,
  toTemplateCollection,
  type TemplateCollection,
} from "./lib/zt-collection.ts";
export {
  getCollectionNodesByLibrary,
  type CollectionNode,
} from "./queries/collections.ts";
export {
  getAttachmentAnnotationCount,
  getAnnotViewAttachments,
  type AnnotViewAttachment,
} from "./queries/annot-view.ts";
export {
  type ItemTag,
  type TagType,
  type TemplateTag,
  tagTypeToName,
} from "./lib/zt-tag.ts";
export {
  type Attachment,
  type AttachmentFile,
  linkModeToName,
} from "./lib/zt-attach.ts";
export { creatorFieldModeToName } from "./lib/zt-creator.ts";
export {
  getCollectionIDByKey,
  getIndexedItemIDsByCollection,
  getNoteItemIDsByCollection,
  getNoteItemIDsByLibrary,
} from "./queries/batch-scope.ts";
export {
  getIndexedItemRowsRange,
  getIndexedItemCount,
  getItemIDBounds,
  type IndexedItemScanRow,
} from "./queries/index-items.ts";
export {
  parseItemDate,
  parseOriginalDate,
  type ItemDate,
} from "./lib/zt-date.ts";
export { isPageNumber } from "./lib/zt-page-label.ts";
export { itemWebUrl } from "./lib/zt-uri.ts";
export {
  annotationHasCacheImage,
  annotationTypeToName,
  type Annotation,
  type ResolvedAnnotationTypeName,
} from "./lib/zt-annot.ts";
export { type AnnotationPositionRaw } from "./lib/zt-annot-pos.ts";
export {
  parseAnnotationPosition,
  type AnnotationPosition,
  type PdfInkPosition,
  type PdfRectsPosition,
  type PdfTextPosition,
} from "./lib/zt-annot-pos.ts";
export {
  withAnnotationCitation,
  type AnnotationTemplateContext,
  type TemplateAnnotation,
} from "./lib/context/zt-template-annot.ts";
export {
  creatorTypePriority,
  type FallibleTemplateLink,
  type TemplateFilenameItemData,
  type TemplateLink,
  type TemplateParentItemData,
} from "./lib/context/zt-template-item.ts";
export {
  CITATION_VARIANTS,
  citekeysToCiteTemplateData,
  DEFAULT_CITATION_VARIANT,
  DEFAULT_LOCATOR_LABEL_SHORT,
  narrowBaseDataToCiteItemData,
  resolveCitedItem,
  type CitationTemplateData,
  type CitationVariant,
  type CiteRef,
  type ResolvedCiteRef,
  type TemplateCiteItemData,
} from "./lib/context/zt-template-cite.ts";
export { attachmentToTemplateData } from "./lib/context/zt-template-attach.ts";
export {
  annotationColorToName,
  annotationColorsForName,
  type AnnotationColorName,
  highlightColorToName,
  textColorToName,
} from "./lib/zt-color.ts";
export {
  parseAnnotationData,
  parseCitationData,
  parseEmbeddedCitationItems,
  parseEmbeddedCitationSnapshot,
  type AnnotationInfo,
  type CitationInfo,
  type CitationItem,
  type ZoteroRef,
} from "./lib/zt-note-mark.ts";
export {
  buildFilenameContext,
  zoteroNoteLink,
  type NoteTemplateContext,
  type TemplateNoteLink,
} from "./lib/context/zt-template-note.ts";
export {
  buildAnnotationParents,
  buildAnnotationsTemplateData,
  buildNoteContextFromSource,
  fetchAnnotationSources,
  fetchAnnotationsTemplateData,
  fetchAttachmentSources,
  fetchNoteContext,
  fetchItemFacets,
  fetchNoteSource,
  type AnnotationParent,
  type AnnotationResolvers,
  type AnnotationSources,
  type ItemFacets,
  type NoteResolvers,
  type NoteSource,
} from "./lib/context/note-context.ts";
export {
  CONTRACT_ROOTS,
  CONTRACT_VERSION,
  TEMPLATE_SLOT_ROOTS,
  type ContractRoot,
  type TemplateSlot,
} from "@zotlit/shared/template-contract";
