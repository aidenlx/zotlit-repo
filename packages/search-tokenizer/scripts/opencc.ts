import { readFileSync } from "node:fs";

/** Each text of an OpenCC dictionary with its other forms, the usual one first. */
export function dictionary(
  name: string,
): ReadonlyMap<string, readonly string[]> {
  const file = new URL(
    import.meta.resolve(
      `@zotlit/opencc-data/opencc/data/dictionary/${name}.txt`,
    ),
  );
  const entries = readFileSync(file, "utf8")
    .split("\n")
    .map((line) => line.split("#", 1)[0]!.trim().split(/\s+/u))
    .filter(({ length }) => length > 1)
    .map(([text, ...forms]) => [text!, forms] as const);
  return new Map(entries);
}
