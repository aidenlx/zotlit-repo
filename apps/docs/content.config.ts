import { Effect, Schema } from "effect";
import type { LLMsOptions } from "fumadocs-core/mdx-plugins";
import { valid as isValidSemVer } from "semver";

import { publishedOn } from "./src/lib/shared.ts";
import { sidebarIconSchema } from "./src/lib/sidebar-tree.ts";

const positiveInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const metaSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    title: Schema.optional(Schema.String),
    pages: Schema.optional(Schema.mutable(Schema.Array(Schema.String))),
    pagesIndex: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    root: Schema.optional(Schema.Boolean),
    defaultOpen: Schema.optional(Schema.Boolean),
    collapsible: Schema.optional(Schema.Boolean),
    icon: Schema.optional(sidebarIconSchema),
  }),
);

const pageFields = {
  title: Schema.String,
  description: Schema.optional(Schema.String),
  icon: Schema.optional(sidebarIconSchema),
  full: Schema.optional(Schema.Boolean),
  _openapi: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
};

const semverSchema = Schema.String.check(
  Schema.makeFilter(
    (val: string) => isValidSemVer(val) !== null || "Invalid semver version",
  ),
);

export const markdownEdition: LLMsOptions = { output: "function" };

const faqEntrySchema = Schema.Struct({
  question: Schema.String,
  answer: Schema.String,
});

export const docsSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    ...pageFields,
    searchTitle: Schema.optional(Schema.String),
    faq: Schema.optional(Schema.mutable(Schema.Array(faqEntrySchema))),
  }),
);

export const changelogSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    title: Schema.optional(Schema.String),
    description: Schema.optional(Schema.String),
    version: semverSchema,
    companion: Schema.optional(semverSchema),
    date: publishedOn,
  }),
);

export const learnSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    title: Schema.String.check(Schema.isMaxLength(60)),
    description: Schema.String.check(Schema.isMaxLength(160)),
    lesson: positiveInt,
    minutes: positiveInt,
    media: Schema.String.check(Schema.isPattern(/^[a-z0-9-]+$/)),
    chore: Schema.String,
    instead: Schema.String,
    lede: Schema.String,
    note: Schema.optional(Schema.String),
    needs: Schema.mutable(
      Schema.Array(
        Schema.Struct({ item: Schema.String, detail: Schema.String }),
      ),
    ).check(Schema.isMinLength(1)),
    steps: Schema.mutable(
      Schema.Array(
        Schema.Struct({
          title: Schema.String,
          alt: Schema.String,
        }),
      ),
    ).check(Schema.isMinLength(1)),
    end: Schema.Struct({
      title: Schema.String,
      caption: Schema.String,
      next: Schema.String,
    }),
    opening: Schema.optional(
      Schema.Struct({
        heading: Schema.String,
        job: Schema.String,
        audience: Schema.String,
        difference: Schema.mutable(Schema.Array(Schema.String)).check(
          Schema.isMinLength(1),
        ),
        limits: Schema.String,
        next: Schema.String,
        shot: positiveInt,
      }),
    ),
    further: Schema.mutable(
      Schema.Array(
        Schema.Struct({
          slug: Schema.String.check(
            Schema.isPattern(/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/),
          ),
          when: Schema.String,
        }),
      ),
    ).check(Schema.isMinLength(2), Schema.isMaxLength(5)),
  }),
);

export const blogSchema = Schema.toStandardSchemaV1(
  Schema.Struct({
    title: Schema.String,
    description: Schema.optional(Schema.String),
    author: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("aidenlx")),
    ),
    date: publishedOn,
  }),
);
