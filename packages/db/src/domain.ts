/** The Zotero domain without the `.sql` statements, so a Node script can import it without `sql-register`. */
export {
  creatorTypePriority,
  itemToTemplateBaseData,
} from "./lib/context/zt-template-item.ts";
export { formatAnnotationSubpath } from "./lib/zt-annot-anchor.ts";
export { parseAnnotationPosition } from "./lib/zt-annot-pos.ts";
export {
  annotationHasCacheImage,
  annotationTypeToName,
} from "./lib/zt-annot.ts";
export { linkModeToName } from "./lib/zt-attach.ts";
export { USER_LIBRARY_ID } from "./lib/constants.ts";
export {
  annotationColorsForName,
  annotationColorToName,
} from "./lib/zt-color.ts";
export { creatorFieldModeToName } from "./lib/zt-creator.ts";
export { parseItemDate, parseOriginalDate } from "./lib/zt-date.ts";
export { tagTypeToName } from "./lib/zt-tag.ts";
export { isChildItemFields } from "./lib/item-types.ts";
