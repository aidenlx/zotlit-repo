import type { SchemaAST } from "effect";
import { Exit, Schema, SchemaParser } from "effect";

// The path of the first transformation (an encoding link) in a schema, at any
// depth, or undefined.
const transformation = (
  ast: SchemaAST.AST,
  path = "",
  seen = new Set<SchemaAST.AST>(),
): string | undefined => {
  if (seen.has(ast)) return undefined;
  seen.add(ast);
  if (ast.encoding !== undefined) return path || "(root)";
  const first = (entries: ReadonlyArray<readonly [string, SchemaAST.AST]>) => {
    for (const [step, inner] of entries) {
      const found = transformation(inner, `${path}${step}`, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  };
  switch (ast._tag) {
    case "Declaration":
      return first(ast.typeParameters.map((inner) => ["", inner] as const));
    case "Objects":
      return first([
        ...ast.propertySignatures.map(
          ({ name, type }) => [`.${String(name)}`, type] as const,
        ),
        ...ast.indexSignatures.flatMap(({ parameter, type }) => [
          ["[key]", parameter] as const,
          ["[*]", type] as const,
        ]),
      ]);
    case "Arrays":
      return first(
        [...ast.elements, ...ast.rest].map((inner) => ["[]", inner] as const),
      );
    case "Union":
      return first(ast.types.map((inner) => ["|", inner] as const));
    case "Suspend":
      return first([["", ast.thunk()]]);
    default:
      return undefined;
  }
};

// A check built once from a schema: true when the input passes the schema.
// It can answer false for a valid input; the parser then decides.
type Guard = (input: unknown) => boolean;

// The guard of the named fields of each Web API record, by their Struct.
const recordGuards = new WeakMap<SchemaAST.AST, Guard>();

const isPlainRecord = (input: unknown): input is Record<string, unknown> =>
  typeof input === "object" &&
  input !== null &&
  Object.getPrototypeOf(input) === Object.prototype;

const passes = (
  check: SchemaAST.Check<unknown>,
  input: unknown,
  ast: SchemaAST.AST,
): boolean =>
  check._tag === "Filter"
    ? check.run(input, ast, {}) === undefined
    : check.checks.every((inner) => passes(inner, input, ast));

const guard = (ast: SchemaAST.AST): Guard => {
  const shape = shapeGuard(ast);
  const checks = ast.checks;
  if (checks === undefined) return shape;
  return (input) => {
    if (!shape(input)) return false;
    for (const check of checks) if (!passes(check, input, ast)) return false;
    return true;
  };
};

const shapeGuard = (ast: SchemaAST.AST): Guard => {
  switch (ast._tag) {
    case "String":
      return (input) => typeof input === "string";
    case "Number":
      return (input) => typeof input === "number";
    case "Boolean":
      return (input) => typeof input === "boolean";
    case "Null":
      return (input) => input === null;
    case "Unknown":
      return () => true;
    case "Literal": {
      const literal = ast.literal;
      return (input) => input === literal;
    }
    case "Union": {
      if (ast.options?.mode === "oneOf") break;
      const members = ast.types.map(guard);
      return (input) => members.some((member) => member(input));
    }
    case "Arrays": {
      if (ast.elements.length > 0 || ast.rest.length !== 1) break;
      const element = guard(ast.rest[0]!);
      return (input) => {
        if (!Array.isArray(input)) return false;
        for (let index = 0; index < input.length; index++)
          if (!element(input[index])) return false;
        return true;
      };
    }
    case "Objects": {
      const [index, ...more] = ast.indexSignatures;
      if (index !== undefined) {
        if (
          more.length > 0 ||
          ast.propertySignatures.length > 0 ||
          index.parameter._tag !== "String" ||
          index.parameter.checks !== undefined
        )
          break;
        const value = guard(index.type);
        return (input) =>
          isPlainRecord(input) &&
          Object.keys(input).every((key) => value(input[key]));
      }
      const fields = new Map(
        ast.propertySignatures.map(({ name, type }) => [
          name,
          { check: guard(type), required: type.context?.isOptional !== true },
        ]),
      );
      const required = [...fields.values()].filter(
        (field) => field.required,
      ).length;
      return (input) => {
        if (!isPlainRecord(input)) return false;
        let found = 0;
        for (const key in input) {
          const field = fields.get(key);
          if (field === undefined) continue;
          if (!field.check(input[key])) return false;
          if (field.required) found++;
        }
        return found === required;
      };
    }
    case "Declaration": {
      const record = recordGuards.get(ast.typeParameters[0]!);
      if (record !== undefined) return record;
      break;
    }
    default:
      break;
  }
  return Schema.is(Schema.make<Schema.Top>(ast));
};

// A Web API record: the decode checks the named fields and keeps the record
// whole, so every other field stays in it unread. The guard of the named
// fields accepts a valid record; the parser runs only on a record the guard
// does not accept, and gives its issue.
const withRest = <const Fields extends Schema.Struct.Fields>(
  fields: Fields,
) => {
  type Kept = Schema.Struct.Type<Fields> & {
    readonly [key: string]: unknown;
  };
  const named = Schema.Struct(fields);
  const transformed = transformation(named.ast);
  if (transformed !== undefined) {
    throw new Error(
      `A Web API record keeps its input as its decoded value, so its named field ${transformed} must not have a transformation`,
    );
  }
  const valid = guard(named.ast);
  recordGuards.set(named.ast, valid);
  return Schema.declareConstructor<Kept>()(
    [named],
    ([named]) => {
      const decode = SchemaParser.decodeUnknownExit(named);
      return (input, _ast, options) => {
        if (valid(input)) return Exit.succeed(input as Kept);
        const exit = decode(input, options);
        return Exit.isFailure(exit) ? exit : Exit.succeed(input as Kept);
      };
    },
    { toCodecJson: () => undefined },
  );
};

const optional = Schema.optionalKey;

// The md5 of a stored file as a Zotero client writes it: the hex digest
// (zotero@10.0.10:chrome/content/zotero/xpcom/utilities_internal.js:218).
export const Md5 = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{32}$/u),
).pipe(Schema.brand("Md5"));
export type Md5 = typeof Md5.Type;

const isMd5 = Schema.is(Md5);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const isGroupID = (key: string) =>
  Number.isSafeInteger(Number(key)) && String(Number(key)) === key;

// The dataserver writes each key of the group version map as a group ID, an
// integer (zotero-dataserver@318c442:controllers/GroupsController.php:279).
export const VersionMap = Schema.Record(Schema.String, Schema.Int).check(
  Schema.makeFilter((versions) =>
    Object.keys(versions)
      .filter((key) => !isGroupID(key))
      .map((key) => ({
        path: [key],
        issue: "Expected a group ID, an integer",
      })),
  ),
);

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
  linkMode: optional(Schema.String),
  contentType: optional(Schema.String),
  charset: optional(Schema.String),
  filename: optional(Schema.String),
  path: optional(Schema.String),
  md5: optional(Schema.Unknown),
  mtime: optional(Schema.Unknown),
  lastRead: optional(Schema.NullOr(Schema.Finite)),
  annotationType: optional(Schema.String),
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

const object = <
  Data extends Schema.Top,
  Links extends Schema.Struct.Fields = Record<never, never>,
>(
  data: Data,
  links?: Links,
) =>
  withRest({
    key: Schema.NonEmptyString,
    version: Schema.Int,
    library: Library,
    links: optional(withRest((links ?? {}) as Links)),
    meta: optional(
      withRest({
        createdByUser: optional(User),
        lastModifiedByUser: optional(User),
      }),
    ),
    data,
  });

// The file that Zotero storage holds for an attachment; `length` is its size
// in bytes, absent for a snapshot stored as a ZIP.
const Enclosure = withRest({ length: optional(Schema.Unknown) });

export const Item = object(ItemData, { enclosure: optional(Enclosure) });
export type Item = typeof Item.Type;

/**
 * The md5, mtime and stored size of an attachment's file, each `null` when
 * the item has none or has a value that is not a usable fact: Zotero clients
 * write md5 as hex and mtime as whole milliseconds, but the dataserver stores
 * any md5 a client writes (zotero-dataserver@318c442:model/Items.inc.php:1850),
 * so one odd item must not stop the read of its library. `unusable` names the
 * members that had such a value.
 */
export interface StoredFileFacts {
  readonly md5: Md5 | null;
  readonly mtime: number | null;
  readonly size: number | null;
  readonly unusable: ReadonlyArray<"md5" | "mtime" | "length">;
}

export const storedFileFacts = ({ data, links }: Item): StoredFileFacts => {
  const unusable: Array<"md5" | "mtime" | "length"> = [];
  const md5 =
    typeof data.md5 === "string" && isMd5(data.md5.toLowerCase())
      ? data.md5.toLowerCase()
      : null;
  if (md5 === null && data.md5 != null) unusable.push("md5");
  const mtime = isCount(data.mtime) ? data.mtime : null;
  if (mtime === null && data.mtime != null) unusable.push("mtime");
  const length = links?.enclosure?.length;
  const size = isCount(length) ? length : null;
  if (size === null && length != null) unusable.push("length");
  return { md5: md5 as Md5 | null, mtime, size, unusable };
};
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

export const CslItem = withRest({ id: Schema.String, type: Schema.String });
