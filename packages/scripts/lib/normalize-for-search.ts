import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseSync } from "oxc-parser";

import { regex } from "@zotlit/config/regex";

export const NORMALIZE_FOR_SEARCH_FILE =
  "chrome/content/zotero/xpcom/utilities_internal.js";

const MEMBER = regex(
  "Zotero\\.Utilities\\.Internal\\.(?<name>[A-Za-z_$][\\w$]*)",
  "g",
);

interface Span {
  readonly start: number;
  readonly end: number;
}

interface Property extends Span {
  readonly type: string;
  readonly key?: { readonly type: string; readonly name?: string };
}

function internalObject(
  body: readonly unknown[],
): readonly Property[] | undefined {
  for (const statement of body as {
    type: string;
    expression?: {
      type: string;
      left?: { type: string; object?: unknown; property?: { name?: string } };
      right?: { type: string; properties?: Property[] };
    };
  }[]) {
    const { expression } = statement;
    if (
      statement.type === "ExpressionStatement" &&
      expression?.type === "AssignmentExpression" &&
      expression.left?.type === "MemberExpression" &&
      expression.left.property?.name === "Internal" &&
      expression.right?.type === "ObjectExpression"
    )
      return expression.right.properties;
  }
  return undefined;
}

/** The members of `Zotero.Utilities.Internal` that `normalizeForSearch` reads, with the licence header of their file, as a script that assigns them to `Zotero.Utilities.Internal`. */
export async function normalizeForSearch(tree: string): Promise<string> {
  const source = await readFile(join(tree, NORMALIZE_FOR_SEARCH_FILE), "utf8");
  const { program, comments } = parseSync(NORMALIZE_FOR_SEARCH_FILE, source, {
    sourceType: "script",
  });
  const properties = internalObject(program.body);
  if (properties === undefined)
    throw new Error(
      `${NORMALIZE_FOR_SEARCH_FILE} assigns no object to Zotero.Utilities.Internal: compare normalizeForSearch with packages/shared/src/search-fold.ts by hand and change this extract.`,
    );
  const byName = new Map(
    properties.flatMap((property) =>
      property.type === "Property" && property.key?.type === "Identifier"
        ? [[property.key.name ?? "", property] as const]
        : [],
    ),
  );
  const wanted = ["normalizeForSearch"];
  for (let at = 0; at < wanted.length; at++) {
    const name = wanted[at] ?? "";
    const property = byName.get(name);
    if (property === undefined)
      throw new Error(
        `${NORMALIZE_FOR_SEARCH_FILE} has no member Zotero.Utilities.Internal.${name}: compare normalizeForSearch with packages/shared/src/search-fold.ts by hand and change this extract.`,
      );
    for (const match of source
      .slice(property.start, property.end)
      .matchAll(MEMBER)) {
      const member = match.groups?.name;
      if (member !== undefined && !wanted.includes(member)) wanted.push(member);
    }
  }
  const members = [...wanted]
    .map((name) => byName.get(name) as Property)
    .toSorted((a, b) => a.start - b.start)
    .map((property) => source.slice(property.start, property.end));
  const licence = comments[0];
  const header =
    licence === undefined
      ? ""
      : `${source.slice(licence.start, licence.end)}\n\n`;
  return `${header}// The members of Zotero.Utilities.Internal in ${NORMALIZE_FOR_SEARCH_FILE} that normalizeForSearch reads.\nZotero.Utilities.Internal = {\n\t${members.join(",\n\n\t")},\n};\n`;
}
