import { parseSync } from "vite";
import { expect, it } from "vitest";

import { aboveFloorSyntax, floorSyntax } from "./floor-syntax.ts";

const check = (code: string) =>
  aboveFloorSyntax(parseSync("bundle.js", code).program);

it("reports each using and await using declaration that a floor bundle keeps", () => {
  const code =
    "function open() { using lock = take(); }\nasync function load() { await using file = read(); }";
  expect(check(code)).toEqual([
    `\`using\` declaration at offset ${code.indexOf("using lock")}`,
    `\`await using\` declaration at offset ${code.indexOf("await using")}`,
  ]);
});

it("accepts lowered disposal and a variable named using", () => {
  const code =
    "const using = 1;\nfunction open() { const lock = take(); try { work(using); } finally { lock[Symbol.dispose](); } }";
  expect(check(code)).toEqual([]);
});

it("fails a build whose chunk keeps a using declaration, and says how to lower it", () => {
  const code = "function open() { using lock = take(); }";
  const errors: string[] = [];
  const generateBundle = floorSyntax().generateBundle as (
    this: { error(message: string): void },
    options: unknown,
    bundle: Record<string, { type: string; fileName: string; code: string }>,
  ) => void;

  generateBundle.call(
    {
      error: (message) => {
        errors.push(message);
      },
    },
    {},
    { "main.js": { type: "chunk", fileName: "main.js", code } },
  );

  expect(errors).toEqual([
    [
      "main.js holds syntax that the Mobile floor cannot parse:",
      `\`using\` declaration at offset ${code.indexOf("using lock")}`,
      "Build it with the Mobile floor as its target (mobileFloorTargets), so the bundler lowers these declarations. If that is its target already, the resolved Rolldown does not lower them: run `pnpm why rolldown` and keep Vite on a version whose Rolldown is 1.3 or later.",
    ].join("\n"),
  ]);
});
