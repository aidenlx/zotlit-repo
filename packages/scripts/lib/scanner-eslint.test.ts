import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { PUBLISHED_PLUGINS } from "./shell/plugins.ts";

const ROOT = join(import.meta.dirname, "../../..");

interface ConfigError {
  readonly code: number;
  readonly file?: { readonly fileName: string; readonly text: string };
  readonly start?: number;
  readonly length?: number;
}

// Each error as "<tsconfig>(<line>): TS<code> <rejected text>".
function describeError({ code, file, start = 0, length = 0 }: ConfigError) {
  if (file === undefined) return `TS${code}`;
  const line = file.text.slice(0, start).split("\n").length;
  const name = relative(ROOT, file.fileName);
  return `${name}(${line}): TS${code} ${file.text.slice(start, start + length)}`;
}

interface ReviewTypeScript {
  readonly version: string;
  readConfigFile(
    path: string,
    read: (path: string) => string | undefined,
  ): { readonly config?: unknown };
  parseJsonConfigFileContent(
    json: unknown,
    host: object,
    basePath: string,
  ): { readonly errors: readonly ConfigError[] };
  readonly sys: object & { readFile(path: string): string | undefined };
}

// The review runs eslint at the root, and typescript-eslint parses each
// tsconfig with the TypeScript that it loads, not with the catalog TypeScript.
function reviewTypeScript(): ReviewTypeScript {
  const fromRoot = createRequire(join(ROOT, "package.json"));
  const parser = fromRoot.resolve("typescript-eslint");
  return createRequire(parser)("typescript") as ReviewTypeScript;
}

const REVIEWED_APPS = [
  ...new Set(Object.values(PUBLISHED_PLUGINS).map(({ app }) => app)),
].filter((app) => existsSync(join(ROOT, app, "tsconfig.review.json")));

describe("the tsconfig of the Obsidian guideline review", () => {
  it("has a tsconfig for each reviewed plugin", () => {
    expect(REVIEWED_APPS).toContain("apps/obsidian");
    expect(REVIEWED_APPS).toContain("apps/reader");
  });

  it.each(REVIEWED_APPS)(
    "%s/tsconfig.review.json has no error in the TypeScript of the review",
    (app) => {
      const ts = reviewTypeScript();
      const path = join(ROOT, app, "tsconfig.review.json");
      const { config } = ts.readConfigFile(path, (file) =>
        ts.sys.readFile(file),
      );
      const { errors } = ts.parseJsonConfigFileContent(
        config,
        ts.sys,
        dirname(path),
      );
      expect(errors.map(describeError), `TypeScript ${ts.version}`).toEqual([]);
    },
  );
});
