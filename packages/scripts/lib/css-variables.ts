import type { Node } from "oxc-parser";
import { parseSync, Visitor } from "oxc-parser";

import { regex } from "@zotlit/config/regex";

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export interface VariableUse {
  readonly path: string;
  readonly line: number;
  readonly name: string;
}

const cssDeclaration = regex("(?<=[{};]\\s*)(--[\\w-]+)\\s*:", "g");
const cssProperty = regex("@property\\s+(--[\\w-]+)", "g");
/** `[--x:1px]` in a class, or `--x: 1px` in the text of a style attribute. */
const declarationInText = regex("(?:^|[;[])\\s*(--[\\w-]+)\\s*:", "g");
/** Tailwind compiles `bg-(--x)` and `text-(length:--x)` to `var(--x)`. */
const readWithoutFallback = regex(
  "(?:\\bvar\\(|-\\((?:[a-z-]+:)?)\\s*(--[\\w-]+)\\s*(?:,\\s*)?\\)",
  "g",
);
/** Tailwind compiles `bg-[--x]` to the bare name, which is no value. */
const bareInBrackets = regex("-\\[(?:[a-z-]+:)?(--[\\w-]+)\\]", "g");

const cssComment = regex("/\\*[\\s\\S]*?\\*/", "g");
/** Tailwind writes no variable of a `@theme inline reference` block to the stylesheet. */
const themeBlock = regex(
  "@theme[^{]*\\{(?:[^{}]|\\{(?:[^{}]|\\{[^{}]*})*})*}",
  "g",
);

const blank = (text: string) => text.replaceAll(/[^\n]/g, " ");
const withoutComments = (css: string) => css.replaceAll(cssComment, blank);

export function declaredInCss(css: string): Set<string> {
  const source = withoutComments(css).replaceAll(themeBlock, blank);
  return new Set(
    [cssDeclaration, cssProperty].flatMap((pattern) =>
      Array.from(source.matchAll(pattern), ([, name = ""]) => name),
    ),
  );
}

function declaredInCode({ path, text }: SourceFile): string[] {
  if (!text.includes("--")) return [];
  const names: string[] = [];
  const addName = (node: Node | undefined) => {
    if (node?.type !== "Literal" || typeof node.value !== "string") return;
    if (node.value.startsWith("--")) names.push(node.value);
  };
  const addDeclarations = (value: string) => {
    for (const [, name = ""] of value.matchAll(declarationInText))
      names.push(name);
  };
  new Visitor({
    Literal({ value }) {
      if (typeof value === "string") addDeclarations(value);
    },
    TemplateElement({ value }) {
      addDeclarations(value.raw);
    },
    ObjectExpression({ properties }) {
      for (const property of properties)
        if (property.type === "Property") addName(property.key);
    },
    CallExpression({ callee, arguments: [name] }) {
      if (
        callee.type === "MemberExpression" &&
        callee.property.type === "Identifier" &&
        callee.property.name === "setProperty"
      )
        addName(name);
    },
  }).visit(parseSync(path, text).program);
  return names;
}

const isCss = (path: string) => path.endsWith(".css");

function variablesIn(
  { path, text }: SourceFile,
  pattern: typeof readWithoutFallback | typeof bareInBrackets,
): VariableUse[] {
  const source = isCss(path) ? withoutComments(text) : text;
  return Array.from(source.matchAll(pattern), ({ index, 1: name = "" }) => ({
    path,
    line: source.slice(0, index).split("\n").length,
    name,
  }));
}

export function undefinedVariables(
  files: readonly SourceFile[],
  host: Iterable<string>,
): VariableUse[] {
  const defined = new Set(host);
  for (const file of files)
    for (const name of isCss(file.path)
      ? declaredInCss(file.text)
      : declaredInCode(file))
      defined.add(name);
  return files
    .flatMap((file) => variablesIn(file, readWithoutFallback))
    .filter(({ name }) => !defined.has(name));
}

export const bareVariables = (files: readonly SourceFile[]): VariableUse[] =>
  files.flatMap((file) => variablesIn(file, bareInBrackets));
