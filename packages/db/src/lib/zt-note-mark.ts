import { Option, Schema } from "effect";

export interface ZoteroRef {
  libraryType: "user" | "group";
  groupID: number | null;
  key: string;
}

export interface CitationItem {
  uris: string[];
  ref: ZoteroRef | null;
  locator?: string;
  label?: string;
  suppressAuthor?: boolean;
  prefix?: string;
  suffix?: string;
}

export interface CitationInfo {
  citationItems: CitationItem[];
}

export interface AnnotationInfo {
  annotationKey: string;
  attachmentURI: string;
  attachment: ZoteroRef | null;
  color?: string;
  pageLabel?: string;
  citationItem?: CitationItem;
}

const ITEM_URI = new URLPattern({
  protocol: "http",
  hostname: "zotero.org",
  pathname: "/:type(users|groups){/local}?/:libraryID/items/:key",
});

export function parseItemUri(uri: string): ZoteroRef | null {
  const groups = ITEM_URI.exec(uri)?.pathname.groups;
  const key = groups?.key;
  if (!key) return null;
  if (groups.type === "groups") {
    const groupID = Number(groups.libraryID);
    if (!Number.isInteger(groupID)) return null;
    return { libraryType: "group", groupID, key };
  }
  return { libraryType: "user", groupID: null, key };
}

const CitationItemSchema = Schema.Struct({
  uris: Schema.mutable(Schema.Array(Schema.String)),
  locator: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  label: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  "suppress-author": Schema.optionalKey(Schema.UndefinedOr(Schema.Boolean)),
  prefix: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  suffix: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
});

const CitationSchema = Schema.Struct({
  citationItems: Schema.Array(CitationItemSchema),
});

const AnnotationSchema = Schema.Struct({
  attachmentURI: Schema.String,
  annotationKey: Schema.String,
  color: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  pageLabel: Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
  citationItem: Schema.optionalKey(Schema.UndefinedOr(CitationItemSchema)),
});

function parseDataAttribute<TSchema extends Schema.Decoder<unknown>>(
  schema: TSchema,
  encoded: string | null,
): TSchema["Type"] | null {
  if (encoded === null) return null;
  let json: unknown;
  try {
    json = JSON.parse(decodeURIComponent(encoded));
  } catch {
    return null;
  }
  return Option.getOrNull(Schema.decodeUnknownOption(schema)(json));
}

function toCitationItem(raw: typeof CitationItemSchema.Type): CitationItem {
  let ref: ZoteroRef | null = null;
  for (const uri of raw.uris) {
    ref = parseItemUri(uri);
    if (ref) break;
  }
  return {
    uris: raw.uris,
    ref,
    ...(raw.locator !== undefined ? { locator: raw.locator } : {}),
    ...(raw.label !== undefined ? { label: raw.label } : {}),
    ...(raw["suppress-author"] !== undefined
      ? { suppressAuthor: raw["suppress-author"] }
      : {}),
    ...(raw.prefix !== undefined ? { prefix: raw.prefix } : {}),
    ...(raw.suffix !== undefined ? { suffix: raw.suffix } : {}),
  };
}

export function parseCitationData(encoded: string | null): CitationInfo | null {
  const data = parseDataAttribute(CitationSchema, encoded);
  if (!data) return null;
  return { citationItems: data.citationItems.map(toCitationItem) };
}

const EmbeddedCitationItemSchema = Schema.Struct({
  uris: Schema.Array(Schema.String),
  itemData: Schema.optionalKey(
    Schema.UndefinedOr(
      Schema.StructWithRest(
        Schema.Struct({
          "citation-key": Schema.optionalKey(Schema.UndefinedOr(Schema.String)),
        }),
        [Schema.Record(Schema.String, Schema.Unknown)],
      ),
    ),
  ),
});

export function parseEmbeddedCitationItems(
  encoded: string | null,
): Map<string, string> {
  const map = new Map<string, string>();
  const data = parseDataAttribute(
    Schema.Array(EmbeddedCitationItemSchema),
    encoded,
  );
  if (!data) return map;
  for (const entry of data) {
    const citationKey = entry.itemData?.["citation-key"];
    if (!citationKey) continue;
    for (const uri of entry.uris) {
      if (!map.has(uri)) map.set(uri, citationKey);
    }
  }
  return map;
}

export function parseEmbeddedCitationSnapshot(
  encoded: string | null,
): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  const data = parseDataAttribute(
    Schema.Array(EmbeddedCitationItemSchema),
    encoded,
  );
  if (!data) return map;
  for (const entry of data) {
    if (!entry.itemData) continue;
    for (const uri of entry.uris) {
      if (!map.has(uri)) map.set(uri, entry.itemData);
    }
  }
  return map;
}

export function parseAnnotationData(
  encoded: string | null,
): AnnotationInfo | null {
  const data = parseDataAttribute(AnnotationSchema, encoded);
  if (!data) return null;
  return {
    annotationKey: data.annotationKey,
    attachmentURI: data.attachmentURI,
    attachment: parseItemUri(data.attachmentURI),
    ...(data.color !== undefined ? { color: data.color } : {}),
    ...(data.pageLabel !== undefined ? { pageLabel: data.pageLabel } : {}),
    ...(data.citationItem
      ? { citationItem: toCitationItem(data.citationItem) }
      : {}),
  };
}
