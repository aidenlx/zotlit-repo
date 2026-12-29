import { regex } from "@zotlit/config/regex";

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

export interface UndefinedVariable {
  readonly path: string;
  readonly line: number;
  readonly name: string;
}

const cssDeclaration = regex("(?<=[{};]\\s*)(--[\\w-]+)\\s*:", "g");
const cssProperty = regex("@property\\s+(--[\\w-]+)", "g");
const declarationInCode = regex("(?<=[\\s;\"'`[])(--[\\w-]+)\\s*:", "g");
const quotedName = regex(
  "(?<!getPropertyValue\\(\\s*)[\"'`](--[\\w-]+)[\"'`]",
  "g",
);
/** Tailwind compiles `bg-(--x)` and `text-(length:--x)` to `var(--x)`. */
const readWithoutFallback = regex(
  "(?:\\bvar\\(|-\\((?:[a-z-]+:)?)\\s*(--[\\w-]+)\\s*\\)",
  "g",
);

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

const declaredInCode = (code: string): string[] =>
  [declarationInCode, quotedName].flatMap((pattern) =>
    Array.from(code.matchAll(pattern), ([, name = ""]) => name),
  );

const isCss = (path: string) => path.endsWith(".css");

export function undefinedVariables(
  files: readonly SourceFile[],
  host: Iterable<string>,
): UndefinedVariable[] {
  const defined = new Set(host);
  for (const { path, text } of files)
    for (const name of isCss(path) ? declaredInCss(text) : declaredInCode(text))
      defined.add(name);
  return files.flatMap(({ path, text }) => {
    const source = isCss(path) ? withoutComments(text) : text;
    return Array.from(
      source.matchAll(readWithoutFallback),
      ({ index, 1: name = "" }) => ({
        path,
        line: source.slice(0, index).split("\n").length,
        name,
      }),
    ).filter(({ name }) => !defined.has(name));
  });
}
