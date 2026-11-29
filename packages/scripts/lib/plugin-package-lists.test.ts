import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  configIncludes,
  readConfig,
  stylesheetSources,
} from "./plugin-package-lists.ts";

const scratch = await mkdtemp(join(tmpdir(), "zt-plugin-package-lists-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

async function scratchFile(name: string, text: string) {
  const path = join(scratch, name);
  await writeFile(path, text);
  return path;
}

describe("stylesheetSources", () => {
  it("reads each @source path that Tailwind scans, in any quoting", async () => {
    const path = await scratchFile(
      "main.css",
      [
        "@source '../packages/annotations/src';",
        '@source "../packages/citations/src"; /* the citation views */',
        '@source not "../packages/notes/src";',
        '@source inline("zt:p-4");',
      ].join("\n"),
    );
    expect(await stylesheetSources(path)).toEqual([
      join(scratch, "../packages/annotations/src"),
      join(scratch, "../packages/citations/src"),
    ]);
  });
});

describe("readConfig and configIncludes", () => {
  it("reads a JSONC config with comments and a one-line include list", async () => {
    const path = await scratchFile(
      "tsconfig.review.json",
      '{\n  // the review program\n  "include": ["./src", "../../packages/notes/src"],\n}\n',
    );
    expect(readConfig(path)).toEqual({
      include: ["./src", "../../packages/notes/src"],
    });
    expect(configIncludes(path)).toEqual([
      join(scratch, "src"),
      join(scratch, "../../packages/notes/src"),
    ]);
  });
});
