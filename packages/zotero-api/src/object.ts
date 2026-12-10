import { Schema } from "effect";

const Rest = [Schema.Record(Schema.String, Schema.Unknown)] as const;

const withRest = <const Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.StructWithRest(Schema.Struct(fields), Rest);

const optional = Schema.optionalKey;

export const VersionMap = Schema.Record(Schema.String, Schema.Int);

export const Library = withRest({
  type: Schema.Literals(["user", "group"]),
  id: Schema.Int,
});
export type Library = typeof Library.Type;

const User = withRest({
  id: Schema.Int,
  username: Schema.String,
  name: optional(Schema.String),
});

const Tag = withRest({ tag: Schema.String, type: optional(Schema.Int) });
export type Tag = typeof Tag.Type;

const Creator = Schema.Union([
  withRest({
    creatorType: Schema.String,
    firstName: optional(Schema.String),
    lastName: Schema.String,
  }),
  withRest({ creatorType: Schema.String, name: Schema.String }),
]);
export type Creator = typeof Creator.Type;

export const isSingleFieldCreator = (
  creator: Creator,
): creator is Extract<Creator, { readonly name: string }> => "name" in creator;

const Relations = Schema.Record(
  Schema.String,
  Schema.Union([Schema.String, Schema.Array(Schema.String)]),
);

const Deleted = Schema.Union([Schema.Boolean, Schema.Literals([0, 1])]);

export const ItemData = withRest({
  key: Schema.NonEmptyString,
  version: Schema.Int,
  itemType: Schema.String,
  parentItem: optional(Schema.Union([Schema.String, Schema.Literal(false)])),
  creators: optional(Schema.Array(Creator)),
  tags: optional(Schema.Array(Tag)),
  collections: optional(Schema.Array(Schema.String)),
  relations: optional(Relations),
  dateAdded: optional(Schema.String),
  dateModified: optional(Schema.String),
  deleted: optional(Deleted),
  inPublications: optional(Schema.Boolean),
  note: optional(Schema.String),
  linkMode: optional(
    Schema.Literals([
      "imported_file",
      "imported_url",
      "linked_file",
      "linked_url",
      "embedded_image",
    ]),
  ),
  contentType: optional(Schema.String),
  charset: optional(Schema.String),
  filename: optional(Schema.String),
  path: optional(Schema.String),
  md5: optional(Schema.NullOr(Schema.String)),
  mtime: optional(Schema.NullOr(Schema.Finite)),
  lastRead: optional(Schema.NullOr(Schema.Finite)),
  annotationType: optional(
    Schema.Literals(["highlight", "underline", "note", "image", "ink", "text"]),
  ),
  annotationAuthorName: optional(Schema.String),
  annotationText: optional(Schema.String),
  annotationComment: optional(Schema.String),
  annotationColor: optional(Schema.String),
  annotationPageLabel: optional(Schema.String),
  annotationSortIndex: optional(Schema.String),
  annotationPosition: optional(Schema.String),
});
export type ItemData = typeof ItemData.Type;

export const CollectionData = withRest({
  key: Schema.NonEmptyString,
  version: Schema.Int,
  name: Schema.String,
  parentCollection: Schema.Union([Schema.String, Schema.Literal(false)]),
  relations: optional(Relations),
  deleted: optional(Deleted),
});
export type CollectionData = typeof CollectionData.Type;

const object = <Data extends Schema.Top>(data: Data) =>
  withRest({
    key: Schema.NonEmptyString,
    version: Schema.Int,
    library: Library,
    meta: optional(
      withRest({
        createdByUser: optional(User),
        lastModifiedByUser: optional(User),
      }),
    ),
    data,
  });

export const Item = object(ItemData);
export type Item = typeof Item.Type;
export const Collection = object(CollectionData);
export type Collection = typeof Collection.Type;

export const Group = withRest({
  id: Schema.Int,
  version: Schema.Int,
  data: withRest({
    name: Schema.String,
    description: optional(Schema.String),
  }),
});
export type Group = typeof Group.Type;

export const KeyDescription = withRest({
  userID: Schema.Int,
  username: Schema.String,
  access: withRest({
    user: optional(
      withRest({
        library: optional(Schema.Boolean),
        notes: optional(Schema.Boolean),
      }),
    ),
    groups: optional(
      Schema.Record(
        Schema.String,
        withRest({ library: optional(Schema.Boolean) }),
      ),
    ),
  }),
});

export type KeyDescription = typeof KeyDescription.Type;

export const CslItem = withRest({ id: Schema.String });
