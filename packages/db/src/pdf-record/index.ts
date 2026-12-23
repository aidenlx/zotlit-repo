export {
  decodePages,
  decodeRecord,
  encodeRecord,
  partOfPage,
} from "./codec.ts";
export type {
  DoiLinks,
  FontFacts,
  LineFacts,
  OutlineEntry,
  PageFacts,
  PageLink,
  PageStructureRecord,
  PageTarget,
  ReadPage,
  TagFacts,
  TagRole,
  TextQuality,
  TextSpan,
} from "./types.ts";
export { RECORD_SCHEMA_VERSION, TAG_ROLES } from "./types.ts";
