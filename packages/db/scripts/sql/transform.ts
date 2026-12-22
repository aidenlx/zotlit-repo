import { basename } from "node:path";
import { analyze } from "reylo";
import type { StatementDescriptor } from "reylo/generator";
import { SpanMapFeature, SpanMapFidelity } from "tsrs/ast";

import { sqlStatement } from "@zotlit/config/sql-module";

import type { Finding, Range } from "./directives.ts";
import { readDirectives } from "./directives.ts";
import { fullReads } from "./full-reads.ts";
import type { Layout } from "./layouts.ts";
import { layoutsOf } from "./layouts.ts";
import { valueType } from "./value-type.ts";

const DOMAIN_TYPES: Readonly<
  Record<string, { module: string; base: "number" | "string" }>
> = {
  AnnotationType: { module: "#lib/zt-annot.ts", base: "number" },
  CreatorFieldMode: { module: "#lib/zt-creator.ts", base: "number" },
  LibraryType: { module: "#lib/zt-library.ts", base: "string" },
  LinkMode: { module: "#lib/zt-attach.ts", base: "number" },
  TagType: { module: "#lib/zt-tag.ts", base: "number" },
};

const GO_TO =
  SpanMapFeature.Definition |
  SpanMapFeature.TypeDefinition |
  SpanMapFeature.Implementation;

export async function transform(file: string, source: string) {
  const layouts = layoutsOf(file);
  const analyses = await Promise.all(
    layouts.map((layout) =>
      analyze({ sql: source, url: `sqlite:${layout.file}` }),
    ),
  );
  const start = /^(?:--.*\n)*\s*/u.exec(source)![0].length;
  const statement = { start, end: source.trimEnd().length };
  const refusals = new Map(
    analyses.flatMap(({ diagnostics }, index) =>
      diagnostics.map((one): [string, Finding] => [
        `${one.start} ${one.end}`,
        {
          start: one.start,
          end: one.end,
          message: `${one.message} (layout ${layouts[index]!.name})`,
        },
      ]),
    ),
  );
  const { text, findings } =
    refusals.size > 0
      ? { text: "", findings: [...refusals.values()] }
      : declarationOf(file, source, {
          layouts,
          descriptor: analyses.at(-1)!,
          statement,
        });
  const virtual = findings.length > 0 ? refused(file, source, findings) : text;
  return {
    text: virtual,
    extension: ".ts",
    mappings: [
      [
        0,
        virtual.length,
        statement.start,
        statement.end - statement.start,
        SpanMapFidelity.Atom,
        GO_TO,
      ],
    ],
    diagnostics: findings.map(({ message, start, end }) => ({
      messageText: message,
      start,
      length: end - start,
      code: 1,
    })),
  };
}

const rowName = (name: string) =>
  `${name[0]!.toUpperCase()}${name.slice(1)}Row`;

/**
 * Oxlint shows no diagnostic of a `.sql` file. So a statement that breaks a rule has
 * its findings as its type, and each use of it fails with their text.
 */
function refused(
  file: string,
  source: string,
  findings: readonly Finding[],
): string {
  const name = basename(file, ".sql");
  const path = file.slice(file.lastIndexOf("/src/") + 1);
  const messages = findings.map(({ message, start }) => {
    const before = source.slice(0, start).split("\n");
    return `${path}:${before.length}:${before.at(-1)!.length + 1}: ${message}`;
  });
  return `export declare const ${name}: { ${JSON.stringify(messages.join(" "))}: never };
export type ${rowName(name)} = typeof ${name};
`;
}

interface Checked {
  readonly layouts: readonly Layout[];
  readonly descriptor: StatementDescriptor;
  readonly statement: Range;
}

function declarationOf(
  file: string,
  source: string,
  { layouts, descriptor, statement }: Checked,
): { text: string; findings: Finding[] } {
  const name = basename(file, ".sql");
  const findings: Finding[] = [];
  const report = (message: string, { start, end }: Range) =>
    void findings.push({ message, start, end });
  const { types, nullable, scans } = readDirectives(source, report);

  const imports = new Map<string, Set<string>>();
  const importType = (module: string, type: string) => {
    imports.set(module, (imports.get(module) ?? new Set()).add(type));
    return type;
  };
  const unknown = (path: string, kind: string) =>
    report(
      `${path}: no TypeScript type for the SQL type "${kind}". Add it to valueType in packages/db/scripts/sql/value-type.ts, or cast the column.`,
      statement,
    );
  const named = (path: string, type: string) => {
    const line = types.get(path);
    if (!line) return type;
    line.used = true;
    const domain = DOMAIN_TYPES[line.type];
    if (!domain) {
      report(
        `no type ${line.type}. Use one of ${Object.keys(DOMAIN_TYPES).join(", ")}.`,
        line,
      );
      return type;
    }
    const members = type.split(" | ");
    if (members.some((one) => one !== domain.base && one !== "null")) {
      report(
        `@type gives ${path} the type ${line.type}, which is a ${domain.base}, but SQLite gives ${type}.`,
        line,
      );
      return type;
    }
    importType(domain.module, line.type);
    return members.includes("null") ? `${line.type} | null` : line.type;
  };

  importType("@zotlit/sqlite", "Sql");
  const parameters = descriptor.params.map((parameter) => {
    const type = valueType(parameter.type, parameter.name, {
      importType,
      unknown,
      named: (_path, one) => one,
    });
    const line = nullable.get(parameter.name);
    if (line) line.used = true;
    return `${parameter.name}: ${type}${line ? " | null" : ""}`;
  });
  const columns =
    descriptor.result.kind === "table" ? descriptor.result.columns : [];
  const row = columns.map((column) => {
    if (!/^\w+$/u.test(column.name))
      report(
        `the column "${column.name}" has no name. Give it one with \`as\`.`,
        statement,
      );
    const type = valueType(column.type, column.name, {
      importType,
      unknown,
      named,
    });
    return `${column.name}: ${named(column.name, type)}${column.nullable ? " | null" : ""}`;
  });

  for (const layout of layouts)
    for (const table of fullReads(layout, source)) {
      const line = scans.get(table);
      if (line) line.used = true;
      else
        report(
          `on the layout ${layout.name} SQLite reads every row of ${table}, which grows with the library. Start at an indexed column (packages/db/policies/query-authoring.md), or add "-- @scan ${table}: <why one full read is right here>".`,
          statement,
        );
    }

  for (const [path, line] of types)
    if (!line.used) report(`@type names ${path}, which is no column.`, line);
  for (const [parameter, line] of nullable)
    if (!line.used)
      report(`@nullable names ${parameter}, which is no parameter.`, line);
  for (const [table, line] of scans)
    if (!line.used)
      report(
        `@scan names ${table}, but no layout reads all of it. Remove the line.`,
        line,
      );
  const loaded = new Set(sqlStatement(source).parameters);
  if (
    loaded.size !== parameters.length ||
    descriptor.params.some((parameter) => !loaded.has(parameter.name))
  )
    report("write each parameter as `:name`.", statement);

  const result = row.length > 0 ? rowName(name) : "never";
  const text = [
    ...[...imports].map(
      ([module, names]) =>
        `import type { ${[...names].join(", ")} } from ${JSON.stringify(module)};`,
    ),
    ...(row.length > 0
      ? [`export type ${result} = { ${row.join("; ")} };`]
      : []),
    `export declare const ${name}: (params: ${parameters.length > 0 ? `{ ${parameters.join("; ")} }` : "void"}) => Sql<${result}>;`,
    "",
  ].join("\n");
  return { text, findings };
}
