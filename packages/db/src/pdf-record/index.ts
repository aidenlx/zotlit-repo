export {
  decodePages,
  decodeRecord,
  encodeRecord,
  partOfPage,
} from "./codec.ts";
export type {
  FontFacts,
  GraphicBox,
  LineFacts,
  OutlineEntry,
  PageFacts,
  PageGraphics,
  PageLink,
  PageStructureRecord,
  PageTarget,
  TagFacts,
  TagRole,
  TextQuality,
} from "./types.ts";
export { RECORD_SCHEMA_VERSION, TAG_ROLES } from "./types.ts";
