import { MARKUP_TAG_SOURCE } from "@zotlit/db/annotation-markup";

export function visibleText(field: string): string {
  return `${field}.replace(/${MARKUP_TAG_SOURCE.replaceAll("/", "\\/")}/gi, "")`;
}
