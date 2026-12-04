import { Schema } from "effect";

export type TemplateLanguage = "liquid" | "eta";

export const ANNOTATION_HEADER = "--- zotlit:annotation ---";

export const MANAGED_BLOCK_TAG_NAMES: readonly [string, string] = [
  "managed",
  "endmanaged",
];

export const autoTrimSchema = Schema.Literals([false, "nl", "slurp"]);

export const DEFAULT_AUTO_TRIM: Readonly<
  Record<"leading" | "trailing", AutoTrim>
> = {
  leading: false,
  trailing: false,
};

export type AutoTrim = typeof autoTrimSchema.Type;

export const frontmatterMergeStrategySchema = Schema.Literals([
  "replace",
  "append",
  "keep",
]);
export type FrontmatterMergeStrategy =
  typeof frontmatterMergeStrategySchema.Type;

export const RESERVED_FRONTMATTER_KEYS: ReadonlySet<string> = new Set([
  "zotero-key",
  "zotlit-profile",
  "zotero-note-key",
  "zotero-lastmod",
  "zotlit-csl",
]);

export const frontmatterLanguageSchema = Schema.Literals([
  "liquid",
  "javascript",
]);
export type FrontmatterLanguage = typeof frontmatterLanguageSchema.Type;

export const frontmatterFieldSchema = Schema.Struct({
  key: Schema.Trim.check(Schema.isNonEmpty()),
  expr: Schema.Trim.check(Schema.isNonEmpty()),
  merge: frontmatterMergeStrategySchema,
  language: frontmatterLanguageSchema,
});
export type FrontmatterField = typeof frontmatterFieldSchema.Type;
