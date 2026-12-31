import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { it, onTestFinished } from "vitest";
import { startVitest } from "vitest/node";

import { TEST_DIAGNOSTICS_DIR_ENV } from "./vitest-diagnostics.ts";

delete process.env.GITHUB_STEP_SUMMARY;
delete process.env[TEST_DIAGNOSTICS_DIR_ENV];

async function reportOf(
  root: string,
  detectAsyncLeaks: boolean,
): Promise<string> {
  const stdout = new PassThrough();
  const vitest = await startVitest(
    [],
    {
      root,
      config: false,
      watch: false,
      globals: true,
      env: { TZ: "UTC" },
      retry: 1,
      detectAsyncLeaks,
      reporters: [join(import.meta.dirname, "vitest-diagnostics.ts")],
    },
    {},
    { stdout },
  );
  await vitest.close();
  stdout.end();
  return stripVTControlCharacters((await stdout.toArray()).join(""));
}

it("names ZOTLIT_TEST_LEAKS below the list of a run without it", async () => {
  const root = mkdtempSync(join(tmpdir(), "zotlit-diagnostics-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(
    join(root, "flaky.test.js"),
    `let tries = 0;\nit("flakes", () => expect(++tries).toBe(2));\n`,
  );
  const hint = /ZOTLIT_TEST_LEAKS=1 also lists/u;
  const plain = await reportOf(root, false);
  assert.match(plain, /flaky {2}passed on try 2/u);
  assert.match(plain, hint);
  const leaks = await reportOf(root, true);
  assert.match(leaks, /flaky {2}passed on try 2/u);
  assert.doesNotMatch(leaks, hint);
});
