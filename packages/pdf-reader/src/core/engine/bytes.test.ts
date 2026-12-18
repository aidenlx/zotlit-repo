import { glob, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";

it("keeps whole file reads at the vault handle and the engine's copy boundary", async () => {
  const cwd = resolve(import.meta.dirname, "../..");
  const calls: string[] = [];
  for await (const file of glob("**/*.{ts,tsx,js,mjs}", { cwd })) {
    const source = await readFile(resolve(cwd, file), "utf8");
    for (const [method] of source.matchAll(
      /\b(?:readBinary|getData)(?=\s*\()/gu,
    ))
      calls.push(`${file} ${method}`);
  }
  expect(calls.sort()).toEqual([
    "core/engine/engine.ts getData",
    "obsidian/source.ts readBinary",
  ]);
});
