import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { QueryEntry, Type } from "reylo/generator";
import { defineGenerator } from "reylo/generator";

import { regex } from "@zotlit/config/regex";

const TYPE_LINE = regex("^-- @type (?<path>[\\w.]+): (?<type>\\w+)$", "gmu");
const NULLABLE_LINE = regex("^-- @nullable (?<param>\\w+)$", "gmu");
const DIRECTIVE_LINE = /^\s*--\s*@/u;

const DOMAIN_TYPES: Readonly<Record<string, string>> = {
  AnnotationType: "#lib/zt-annot.ts",
  CreatorFieldMode: "#lib/zt-creator.ts",
  LibraryType: "#lib/zt-library.ts",
  LinkMode: "#lib/zt-attach.ts",
  TagType: "#lib/zt-tag.ts",
};

/** Zotero's tables are not STRICT, so Reylo types each column as a union. */
const DECLARED: Readonly<Record<string, string>> = {
  INT: "number",
  INTEGER: "number",
  TEXT: "string",
  TIMESTAMP: "string",
};

const imports = new Map<string, Set<string>>();
const use = (module: string, name: string) => {
  imports.set(module, (imports.get(module) ?? new Set()).add(name));
  return name;
};

interface JsonSchema {
  readonly type?: string | readonly string[];
  readonly items?: JsonSchema;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly anyOf?: readonly JsonSchema[];
}

type Domain = (path: string) => string | undefined;

function jsonType(schema: JsonSchema, path: string, domain: Domain): string {
  const named = domain(path);
  if (named) return named;
  const of = (inner: JsonSchema) => jsonType(inner, path, domain);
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
            `${JSON.stringify(name)}: ${jsonType(value, `${path}.${name}`, domain)}`,
        )
        .join("; ")} }`;
    default:
      return "unknown";
  }
}

function valueType(type: Type, path: string, domain: Domain): string {
  const declared =
    "label" in type ? DECLARED[String(type.label).toUpperCase()] : undefined;
  if (declared) return declared;
  switch (type.kind) {
    case "integer":
    case "float":
    case "boolean":
      return "number";
    case "literal":
      return valueType(type.type, path, domain);
    case "string":
      return "string";
    case "bytes":
      return "Uint8Array";
    case "null":
      return "null";
    case "json":
      return `${use("@zotlit/sqlite", "JsonText")}<${jsonType(("schema" in type ? type.schema : {}) as JsonSchema, path, domain)}>`;
    case "union":
      return [
        ...new Set(type.members.map((one) => valueType(one, path, domain))),
      ].join(" | ");
    default:
      return use("@zotlit/sqlite", "SqlValue");
  }
}

function checkDirectives({ file, raw }: QueryEntry): void {
  for (const [index, line] of raw.split("\n").entries())
    if (
      DIRECTIVE_LINE.test(line) &&
      line.search(TYPE_LINE) < 0 &&
      line.search(NULLABLE_LINE) < 0
    )
      throw new Error(
        `${file}:${index + 1}: cannot read "${line}". Write "-- @type <column>: <type>" or "-- @nullable <parameter>", with one name and no space at the end.`,
      );
}

function namedTypes({ file, raw }: QueryEntry) {
  const types = new Map<string, string>();
  for (const { groups } of raw.matchAll(TYPE_LINE)) {
    const { path, type } = groups as { path: string; type: string };
    const module = DOMAIN_TYPES[type];
    if (!module)
      throw new Error(
        `${file}: no type ${type}. Use one of ${Object.keys(DOMAIN_TYPES).join(", ")}.`,
      );
    types.set(path, use(module, type));
  }
  const unused = new Set(types.keys());
  const domain: Domain = (path) => {
    unused.delete(path);
    return types.get(path);
  };
  return { domain, unused };
}

function moduleOf(query: QueryEntry): string {
  const { file, raw, descriptor, bind } = query;
  const name = basename(file, ".sql");
  checkDirectives(query);
  const { domain, unused } = namedTypes(query);
  const nullable = new Set(
    [...raw.matchAll(NULLABLE_LINE)].map(({ groups }) => groups!["param"]!),
  );
  const params = descriptor.params.map((param) => {
    const type = valueType(param.type, "", () => undefined);
    return `${param.name}: ${type}${nullable.delete(param.name) ? " | null" : ""}`;
  });
  for (const param of nullable)
    throw new Error(
      `${file}: @nullable names ${param}, which is no parameter of it.`,
    );
  const order = (bind.by === "position" ? bind.order : []).map(
    (index) => descriptor.params[index]!.name,
  );
  const columns =
    descriptor.result.kind === "table" ? descriptor.result.columns : [];
  const row = columns.map((column) => {
    if (!/^\w+$/u.test(column.name))
      throw new Error(
        `${file}: the column "${column.name}" has no name. Give it one with \`as\`.`,
      );
    return `${column.name}: ${domain(column.name) ?? valueType(column.type, column.name, domain)}${column.nullable ? " | null" : ""}`;
  });
  for (const path of unused)
    throw new Error(`${file}: @type names ${path}, which is no column of it.`);
  const type = `${name[0]!.toUpperCase()}${name.slice(1)}Row`;
  use("@zotlit/sqlite", "query");
  return [
    ...(row.length > 0 ? [`export type ${type} = { ${row.join("; ")} };`] : []),
    `export const ${name} = query<${params.length > 0 ? `{ ${params.join("; ")} }` : "void"}, ${row.length > 0 ? type : "never"}>(${JSON.stringify(descriptor.sql.replace(/^(?:--.*\n)+/u, "").trim())}, ${JSON.stringify(order)});`,
  ].join("\n");
}

void defineGenerator(({ queries }) => {
  const modules = queries.map(moduleOf);
  const lines = [...imports].flatMap(([module, names]) => {
    const types = [...names].filter((name) => name !== "query");
    const from = JSON.stringify(module);
    return [
      ...(types.length > 0
        ? [`import type { ${types.join(", ")} } from ${from};`]
        : []),
      ...(names.has("query") ? [`import { query } from ${from};`] : []),
    ];
  });
  const out = join(dirname(queries[0]!.file), "queries.gen.ts");
  writeFileSync(
    out,
    `/** Generated from the .sql files of this directory by \`pnpm --filter @zotlit/db generate:queries\`. */\n\n${lines.join("\n")}\n\n${modules.join("\n\n")}\n`,
  );
  execFileSync("oxfmt", [out], { stdio: "ignore" });
  return { files: [out] };
});
