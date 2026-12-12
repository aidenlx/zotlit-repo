import type { ParseError } from "jsonc-parser";
import { parse, printParseErrorCode } from "jsonc-parser";
import { readFileSync } from "node:fs";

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
