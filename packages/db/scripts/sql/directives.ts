import { regex } from "@zotlit/config/regex";

const TYPE_LINE = regex("^-- @type (?<name>[\\w.]+): (?<type>\\w+)$", "u");
const NULLABLE_LINE = regex("^-- @nullable (?<name>\\w+)$", "u");
const SCAN_LINE = regex("^-- @scan (?<name>\\w+): \\S.*$", "u");
const DIRECTIVE_LINE = /^\s*--\s*@/u;

/** A range of the `.sql` file in UTF-16 units. */
export interface Range {
  readonly start: number;
  readonly end: number;
}

export interface Finding extends Range {
  readonly message: string;
}

export interface Directive extends Range {
  used: boolean;
}

export interface Directives {
  readonly types: ReadonlyMap<string, Directive & { readonly type: string }>;
  readonly nullable: ReadonlyMap<string, Directive>;
  readonly scans: ReadonlyMap<string, Directive>;
}

export function readDirectives(
  source: string,
  report: (message: string, at: Range) => void,
): Directives {
  const types = new Map<string, Directive & { type: string }>();
  const nullable = new Map<string, Directive>();
  const scans = new Map<string, Directive>();
  let start = 0;
  for (const line of source.split("\n")) {
    const at = { start, end: start + line.length, used: false };
    start += line.length + 1;
    if (!DIRECTIVE_LINE.test(line)) continue;
    const type = TYPE_LINE.exec(line)?.groups;
    const parameter = NULLABLE_LINE.exec(line)?.groups.name;
    const table = SCAN_LINE.exec(line)?.groups.name;
    if (type) {
      if (types.has(type.name))
        report(`two @type lines name ${type.name}. Keep one.`, at);
      types.set(type.name, { ...at, type: type.type });
    } else if (parameter) nullable.set(parameter, at);
    else if (table) scans.set(table, at);
    else
      report(
        `cannot read this line. Write "-- @type <column>: <type>", "-- @nullable <parameter>" or "-- @scan <table>: <reason>", with one name and no space before the end of the line.`,
        at,
      );
  }
  return { types, nullable, scans };
}
