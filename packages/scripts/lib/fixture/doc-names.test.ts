import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import type { DocNames } from "./doc-names.ts";
import { checkFixtureDocNames, readDocNames } from "./doc-names.ts";

const root = join(import.meta.dirname, "../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("checkFixtureDocNames", () => {
  let names: DocNames;
  beforeAll(async () => {
    names = await readDocNames(root);
  });

  it("finds each name of the docs in the code", () => {
    const { checked, problems } = checkFixtureDocNames(names, read);
    expect(problems).toEqual([]);
    expect(checked).toBeGreaterThan(0);
  });

  it.each([
    ["pnpm fixture rebuild", "rebuild", "discard"],
    ["pnpm e2e --project=mobile", "mobile", "desktop, paired"],
    ["ZOTLIT_OLD_ZOTERO=10", "ZOTLIT_OLD_ZOTERO", "ZOTLIT_PAIRED_ZOTERO"],
    ["mise run stroll", "stroll", "walk"],
  ])("reports the stale name in %s", (line, name, valid) => {
    const { checked, problems } = checkFixtureDocNames(names, (path) =>
      path === "docs/fixture.md" ? `# The Fixture\n${line}\n` : "",
    );
    expect(checked).toBe(1);
    expect(problems).toEqual([
      expect.stringContaining(`docs/fixture.md:2 names the`),
    ]);
    expect(problems[0]).toContain(`"${name}"`);
    expect(problems[0]).toContain(valid);
  });
});
