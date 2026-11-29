import { compile } from "@tailwindcss/node";
import type { ParseError } from "jsonc-parser";
import { parse, printParseErrorCode } from "jsonc-parser";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

export function readConfig(path: string): unknown {
  const errors: ParseError[] = [];
  const value: unknown = parse(readFileSync(path, "utf8"), errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0)
    throw new Error(
      `${path} is not valid JSONC: ${printParseErrorCode(errors[0]!.error)} at offset ${errors[0]!.offset}`,
    );
  return value;
}

export async function stylesheetSources(path: string): Promise<string[]> {
  const { sources } = await compile(readFileSync(path, "utf8"), {
    base: dirname(path),
    from: path,
    onDependency: () => {},
  });
  return sources
    .filter(({ negated }) => !negated)
    .map(({ base, pattern }) => join(base, pattern));
}

export function configIncludes(path: string): string[] {
  const { include } = readConfig(path) as { include?: readonly string[] };
  return (include ?? []).map((each) => join(dirname(path), each));
}
