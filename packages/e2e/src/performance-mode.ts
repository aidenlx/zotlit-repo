import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const E2E_PERFORMANCE_ENV = "ZOTLIT_E2E_PERFORMANCE";

export const REFERENCE_MACHINE = {
  model: "Mac16,8",
  dockerCpus: 12,
} as const;

export function checkPerformanceBudgets(assertBudgets: () => void): void {
  if (process.env[E2E_PERFORMANCE_ENV] === "1") assertBudgets();
}

/**
 * The desktop journey files under the folder that call checkPerformanceBudgets, which pnpm e2e:performance runs.
 * It throws for any other file that calls it: the performance run runs desktop journeys only.
 */
export async function performanceFiles(folder: string): Promise<string[]> {
  const files: string[] = [];
  const outside: string[] = [];
  for (const name of (await readdir(folder, { recursive: true })).toSorted()) {
    if (
      !name.endsWith(".ts") ||
      name === "performance-mode.ts" ||
      name.endsWith(".test.ts")
    )
      continue;
    const source = await readFile(join(folder, name), "utf8");
    if (!source.includes("checkPerformanceBudgets(")) continue;
    if (
      name.endsWith(".e2e.ts") &&
      !/^paired-[^/]*$|\.(?:mobile|ios|walk)\.e2e\.ts$/.test(name)
    )
      files.push(name);
    else outside.push(name);
  }
  if (outside.length > 0)
    throw new Error(
      `${outside.join(", ")} call checkPerformanceBudgets, and pnpm e2e:performance runs only desktop journey files (src/**/*.e2e.ts but src/paired-*.e2e.ts and src/**/*.{mobile,ios,walk}.e2e.ts). Move the limit into a desktop journey.`,
    );
  return files;
}

export function otherMachine(machine: {
  model: string;
  dockerCpus: number;
}): string | undefined {
  const { model, dockerCpus } = REFERENCE_MACHINE;
  if (machine.model === model && machine.dockerCpus === dockerCpus)
    return undefined;
  return `The limits hold for ${model} with ${dockerCpus} Docker CPUs. This machine is ${machine.model} with ${machine.dockerCpus} Docker CPUs. For the timings without the limits, run pnpm e2e --project=desktop <files>.`;
}
