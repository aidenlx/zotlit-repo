import type { Loc } from "./locator.ts";

export function parseLoc(value: string | undefined): Loc {
  if (value === undefined)
    throw new Error("Give a locator: a JSON object or a CSS selector");
  return value.trimStart().startsWith("{") ? (JSON.parse(value) as Loc) : value;
}

export function need(value: string | undefined, what: string): string {
  if (value === undefined) throw new Error(`Give ${what}`);
  return value;
}
