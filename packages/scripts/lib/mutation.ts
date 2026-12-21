import { existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, relative, sep } from "node:path";

export async function runStryker(
  dir: string,
  file: string,
  {
    subprocess,
    configFile,
  }: { subprocess: boolean; configFile?: string | undefined },
) {
  const source = relative(dir, file).split(sep).join("/");
  if (source.startsWith("../") || !existsSync(file))
    throw new Error(`Missing mutation target in the workspace copy: ${source}`);
  const { Stryker } = await import("@stryker-mutator/core");
  const previous = process.cwd();
  process.chdir(dir);
  try {
    if (configFile && !/^[a-z0-9_.-]+$/iu.test(configFile))
      throw new Error(`Unsupported Vitest config file: ${configFile}`);
    const state = mkdtempSync(".mutation-");
    if (subprocess) {
      symlinkSync(
        join(
          import.meta.dirname,
          `../scripts/mutation-command${extname(import.meta.filename)}`,
        ),
        join(state, "run.ts"),
        "file",
      );
    }
    const runner = subprocess
      ? {
          testRunner: "command",
          coverageAnalysis: "off" as const,
          commandRunner: {
            command: `node ${state}/run.ts${configFile ? ` --config ${configFile}` : ""}`,
          },
          plugins: [],
        }
      : {
          testRunner: "vitest",
          plugins: [
            createRequire(import.meta.url).resolve(
              "@stryker-mutator/vitest-runner",
            ),
          ],
          vitest: { related: false, configFile },
        };
    const results = await new Stryker({
      ...runner,
      inPlace: true,
      tempDirName: `../${state}-backup`,
      disableTypeChecks: false,
      concurrency: 1,
      mutate: [`./${source.replaceAll(/[[*?{(]/gu, "[$&]")}`],
      reporters: ["clear-text"],
    }).runMutationTest();
    const failure = join(state, "failed");
    if (existsSync(failure))
      throw new Error(
        `Incomplete mutation run for ${source}. ${readFileSync(failure, "utf8")}`,
      );
    const count = (status: string) =>
      results.filter((result) => result.status === status).length;
    console.log(
      `${source}: ${count("Killed")} killed, ${count("Survived")} survived, ${count("NoCoverage")} uncovered`,
    );
    if (
      results.some(
        ({ status, statusReason }) =>
          (status === "Killed" &&
            /(?:Test|Hook) timed out in [0-9]+ms/u.test(statusReason ?? "")) ||
          status === "Timeout" ||
          status === "RuntimeError" ||
          status === "CompileError",
      )
    )
      throw new Error(
        `Incomplete mutation run for ${source}. Check the test runner and timeouts.`,
      );
  } finally {
    process.chdir(previous);
  }
}
