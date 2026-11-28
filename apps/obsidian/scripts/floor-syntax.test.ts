import { parseSync } from "vite";
import { expect, it } from "vitest";

import { aboveFloorSyntax } from "./floor-syntax.ts";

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
