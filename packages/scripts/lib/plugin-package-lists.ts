import { compile } from "@tailwindcss/node";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
