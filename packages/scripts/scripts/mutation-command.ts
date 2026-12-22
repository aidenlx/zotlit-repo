import { Option, Schema } from "effect";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const state = dirname(process.argv[1]!);
const report = join(state, "vitest.json");
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      numPassedTests: Schema.Int,
      numFailedTests: Schema.Int,
      testResults: Schema.Array(
        Schema.Struct({
          assertionResults: Schema.Array(
            Schema.Struct({
              status: Schema.String,
              failureMessages: Schema.NullOr(Schema.Array(Schema.String)),
            }),
          ),
        }),
      ),
    }),
  ),
);
rmSync(report, { force: true });
const child = spawnSync(
  process.execPath,
  [
    "node_modules/vitest/vitest.mjs",
    "run",
    ...process.argv.slice(2),
    "--no-fsModuleCache",
    "--reporter=json",
    "--outputFile",
    report,
  ],
  { stdio: "inherit" },
);
// Stryker's command runner counts any nonzero exit as a killed mutant.
try {
  const result = decode(readFileSync(report, "utf8"));
  if (Option.isNone(result))
    throw new Error("Missing test counts in the Vitest report.");
  const counts = result.value;
  const failed = counts.testResults
    .flatMap((suite) => suite.assertionResults)
    .filter((test) => test.status === "failed");
  if (
    failed.some((test) =>
      test.failureMessages?.some((message) =>
        /(?:Test|Hook)TimeoutError:|(?:Test|Hook) timed out in [0-9]+ms/u.test(
          message,
        ),
      ),
    )
  )
    throw new Error("Vitest timed out.");
  if (
    child.status === 0 &&
    counts.numPassedTests > 0 &&
    counts.numFailedTests === 0
  ) {
    const baseline = join(state, "passed");
    const passed = String(counts.numPassedTests);
    if (!existsSync(baseline)) writeFileSync(baseline, passed);
    else if (readFileSync(baseline, "utf8") !== passed)
      throw new Error("Vitest test count changed after mutation.");
  } else if (
    child.status === 1 &&
    failed.length > 0 &&
    failed.length === counts.numFailedTests
  )
    process.exitCode = 1;
  else throw new Error("Vitest exited without a conclusive test result.");
} catch (error) {
  writeFileSync(join(state, "failed"), String(error));
  throw error;
}
