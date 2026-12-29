import { Schema } from "effect";
import { basename } from "node:path";
import { valid } from "semver";

import { ADDON_ID } from "#constant";

const SemverSchema = Schema.String.check(
  Schema.makeFilter(
    (s: string) => valid(s) !== null || "must be a valid semver version",
  ),
);

export const ZoteroManifestSchema = Schema.Struct({
  manifest_version: Schema.Literal(2),
  name: Schema.String,
  version: SemverSchema,
  description: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  author: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  homepage_url: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  icons: Schema.Record(Schema.String, Schema.String),
  applications: Schema.Struct({
    zotero: Schema.Struct({
      id: Schema.Literal(ADDON_ID),
      strict_min_version: Schema.String,
      strict_max_version: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
      update_url: Schema.String,
    }),
  }),
});

export type ZoteroManifest = typeof ZoteroManifestSchema.Type;

const IconSourceSchema = Schema.String.annotate({
  message: "`zotero.icon` must be the package specifier of the icon file",
}).check(Schema.isNonEmpty());

export function iconEntryPath(iconSource: string): string {
  return `icons/${basename(iconSource)}`;
}

function field(data: unknown, name: string): unknown {
  return typeof data === "object" && data !== null
    ? Reflect.get(data, name)
    : undefined;
}

export function parseManifest(
  data: unknown,
  updateUrl: string,
): ZoteroManifest {
  const zotero = field(data, "zotero");

  const iconEntry = iconEntryPath(
    Schema.decodeUnknownSync(IconSourceSchema)(field(zotero, "icon")),
  );

  return Schema.decodeUnknownSync(ZoteroManifestSchema)({
    manifest_version: 2,
    name: "ZotLit",
    version: field(data, "version"),
    description: field(data, "description"),
    author: field(data, "author"),
    homepage_url: field(data, "homepage"),
    icons: {
      32: iconEntry,
      48: iconEntry,
      64: iconEntry,
      96: iconEntry,
    },
    applications: {
      zotero: {
        id: field(zotero, "id"),
        strict_min_version: field(zotero, "strict_min_version"),
        strict_max_version: field(zotero, "strict_max_version"),
        update_url: updateUrl,
      },
    },
  });
}
