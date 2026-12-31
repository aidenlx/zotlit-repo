import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { regex } from "@zotlit/config/regex";
import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";

const PREFIX = "pdf_reader_";
const INPUT = regex("^input \\w+$");
const PLURAL = regex("^local (?<name>\\w+) = (?<count>\\w+): plural$");

interface VariantSource {
  readonly declarations: readonly string[];
  readonly selectors: readonly string[];
  readonly match: Readonly<Record<string, string>>;
}

function englishText(key: string, source: unknown) {
  if (typeof source === "string") return source;
  const [message, ...others] = (
    Array.isArray(source) ? source : []
  ) as Partial<VariantSource>[];
  const { declarations = [], selectors = [], match = {} } = message ?? {};
  const [plural, ...locals] = declarations.filter((line) => !INPUT.test(line));
  const { name, count } = PLURAL.exec(plural ?? "")?.groups ?? {};
  if (
    others.length > 0 ||
    locals.length > 0 ||
    selectors.join() !== name ||
    Object.keys(match).join() !== `${name}=one,${name}=*`
  ) {
    throw new Error(
      `${key} in messages/en.json is not a reader message: write plain text, or one "local name = input: plural" with the matches "name=one" and "name=*" in this order`,
    );
  }
  return { count, one: match[`${name}=one`], other: match[`${name}=*`] };
}

export function stringsModule(
  catalog: Readonly<Record<string, unknown>>,
): string {
  const texts = Object.entries(catalog)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([key, source]) => [key, englishText(key, source)] as const);
  return `const strings = ${JSON.stringify(Object.fromEntries(texts), null, 2)} as const;

export type ReaderStringKey = keyof typeof strings;

export type EnglishText =
  | string
  | { readonly count: string; readonly one: string; readonly other: string };

export const englishStrings: Readonly<Record<ReaderStringKey, EnglishText>> = strings;
`;
}

if (import.meta.main) {
  const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
  const generated = resolve(import.meta.dirname, "../src/generated");
  const catalog = JSON.parse(
    await readFile(join(workspaceRoot, "messages/en.json"), "utf8"),
  ) as Record<string, unknown>;
  await mkdir(generated, { recursive: true });
  await writeFile(join(generated, "strings.ts"), stringsModule(catalog));
}
