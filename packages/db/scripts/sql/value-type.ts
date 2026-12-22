import type { Type } from "reylo/generator";

/** Zotero's tables are not STRICT, so Reylo types each column as a union. */
const DECLARED: Readonly<Record<string, string>> = {
  INT: "number",
  INTEGER: "number",
  TEXT: "string",
  TIMESTAMP: "string",
};

interface JsonSchema {
  readonly type?: string | readonly string[];
  readonly items?: JsonSchema;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly anyOf?: readonly JsonSchema[];
}

export interface TypeContext {
  /** Imports a type and gives its name. */
  use(module: string, name: string): string;
  /** The type that a `@type` line gives to the column or the JSON property at `path`. */
  named(path: string, type: string): string;
  unknown(path: string, kind: string): void;
}

/** The TypeScript of a SQL type. `path` is the name of its column or parameter. */
export function valueType(
  type: Type,
  path: string,
  context: TypeContext,
): string {
  const declared =
    "label" in type ? DECLARED[String(type.label).toUpperCase()] : undefined;
  if (declared) return declared;
  switch (type.kind) {
    case "integer":
    case "float":
    case "boolean":
      return "number";
    case "enum":
    case "literal":
      return valueType(type.type, path, context);
    case "string":
      return "string";
    case "bytes":
      return "Uint8Array";
    case "null":
      return "null";
    case "json":
      return `${context.use("@zotlit/sqlite", "JsonText")}<${jsonType(("schema" in type ? type.schema : {}) as JsonSchema, path, context)}>`;
    case "union":
      return [
        ...new Set(type.members.map((one) => valueType(one, path, context))),
      ].join(" | ");
    case "unknown":
      return context.use("@zotlit/sqlite", "SqlValue");
    default:
      context.unknown(path, type.kind);
      return "unknown";
  }
}

function jsonType(
  schema: JsonSchema,
  path: string,
  context: TypeContext,
): string {
  return context.named(path, plainJsonType(schema, path, context));
}

function plainJsonType(
  schema: JsonSchema,
  path: string,
  context: TypeContext,
): string {
  const of = (inner: JsonSchema) => plainJsonType(inner, path, context);
  if (schema.anyOf) return schema.anyOf.map(of).join(" | ");
  const { type } = schema;
  if (type !== undefined && typeof type !== "string")
    return type.map((one) => of({ ...schema, type: one })).join(" | ");
  switch (type) {
    case "integer":
    case "number":
      return "number";
    case "string":
    case "boolean":
    case "null":
      return type;
    case "array":
      return `(${of(schema.items ?? {})})[]`;
    case "object":
      return `{ ${Object.entries(schema.properties ?? {})
        .map(
          ([name, value]) =>
            `${JSON.stringify(name)}: ${jsonType(value, `${path}.${name}`, context)}`,
        )
        .join("; ")} }`;
    default:
      return "unknown";
  }
}
