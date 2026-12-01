import { Schema } from "effect";
import { basename } from "node:path";
import { valid } from "semver";

export const ZoteroManifestSchema = Schema.Struct({
  manifest_version: Schema.Literal(2),
  name: Schema.String,
  version: Schema.String.check(
    Schema.makeFilter(
      (s: string) => valid(s) !== null || "must be a valid semver version",
    ),
  ),
  description: Schema.optional(Schema.String),
  author: Schema.optional(Schema.String),
  homepage_url: Schema.optional(Schema.String),
  icons: Schema.Record(Schema.String, Schema.String),
  applications: Schema.Struct({
    zotero: Schema.Struct({
      id: Schema.String,
      strict_min_version: Schema.String,
      strict_max_version: Schema.optional(Schema.String),
      update_url: Schema.String,
    }),
  }),
});

export type ZoteroManifest = typeof ZoteroManifestSchema.Type;

const IconSourceSchema = Schema.String.annotate({
  message: "`zotero.icon` must be a package-relative path to the icon file",
}).check(Schema.isNonEmpty());

export function iconEntryPath(iconSource: string): string {
  return `icons/${basename(iconSource)}`;
}

export function parseManifest(data: any, updateUrl: string): ZoteroManifest {
  const {
    version,
    description,
    author,
    homepage,
    zotero: { id, strict_min_version, strict_max_version, icon } = {},
  } = data;

  const iconEntry = iconEntryPath(
    Schema.decodeUnknownSync(IconSourceSchema)(icon),
  );

  return Schema.decodeSync(ZoteroManifestSchema)({
    manifest_version: 2,
    name: "ZotLit",
    version,
    description,
    author,
    homepage_url: homepage,
    icons: {
      32: iconEntry,
      48: iconEntry,
      64: iconEntry,
      96: iconEntry,
    },
    applications: {
      zotero: {
        id,
        strict_min_version,
        strict_max_version,
        update_url: updateUrl,
      },
    },
  });
}
