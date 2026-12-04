import { execFile } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, test } from "vitest";

const execFileAsync = promisify(execFile);
const vitest = join(
  dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))),
  "vitest.mjs",
);
const config = fileURLToPath(
  new URL("__fixtures__/setup-error/vitest.config.ts", import.meta.url),
);

test("Vitest prints the error that a global set-up step throws", async () => {
  const run: { code?: number; stdout: string; stderr: string } =
    await execFileAsync(process.execPath, [vitest, "run", "--config", config], {
      env: { ...process.env, NO_COLOR: "1" },
    }).catch(
      (error: { code: number; stdout: string; stderr: string }) => error,
    );

  expect(run.code).toBe(1);
  expect(`${run.stdout}${run.stderr}`).toContain(
    "Error: The fixture set-up step failed",
  );
}, 30_000);
