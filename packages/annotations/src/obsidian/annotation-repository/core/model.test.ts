import { expectTypeOf, it } from "vitest";

import type { AnnotationRecord } from "./model.ts";

/** The keys of T whose value can be a number. */
type NumericKeys<T> = {
  [K in keyof T]-?: [Extract<T[K], number>] extends [never] ? never : K;
}[keyof T];

/** The keys of T that name a content type or a MIME type. */
type ContentTypeKeys<T> = Extract<
  keyof T,
  `${string}${"ontentType" | "ontent_type" | "imeType" | "ime_type"}${string}`
>;

type TemplateMetadata = NonNullable<AnnotationRecord["templateMetadata"]>;

it("names an Annotation and its Attachment by Indexed Key, with no numeric item ID and no content type of the parent (ADR 0033)", () => {
  expectTypeOf<NumericKeys<AnnotationRecord>>().toEqualTypeOf<"version">();
  expectTypeOf<NumericKeys<TemplateMetadata>>().toBeNever();
  expectTypeOf<ContentTypeKeys<AnnotationRecord>>().toBeNever();
  expectTypeOf<ContentTypeKeys<TemplateMetadata>>().toBeNever();
  expectTypeOf<AnnotationRecord["key"]>().toEqualTypeOf<string>();
  expectTypeOf<AnnotationRecord["parentKey"]>().toEqualTypeOf<string>();
});
