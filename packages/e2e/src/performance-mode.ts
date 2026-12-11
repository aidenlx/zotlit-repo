import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export const E2E_PERFORMANCE_ENV = "ZOTLIT_E2E_PERFORMANCE";

/** The machine that the timing limits were measured on. Change it together with the baseline in the ADR. */
export const REFERENCE_MACHINE = {
  model: "Mac16,8",
  dockerCpus: 12,
  adr: "docs/adr/0116-e2e-timing-limits-use-a-reference-machine.md",
} as const;

export function checkPerformanceBudgets(assertBudgets: () => void): void {
  if (process.env[E2E_PERFORMANCE_ENV] === "1") assertBudgets();
}

/** The desktop journey files in the folder that call checkPerformanceBudgets, which pnpm e2e:performance runs. */
export async function performanceFiles(folder: string): Promise<string[]> {
  const files: string[] = [];
  for (const name of (await readdir(folder)).toSorted()) {
    if (!name.endsWith(".e2e.ts") || name.startsWith("paired-")) continue;
    const source = await readFile(join(folder, name), "utf8");
    if (source.includes("checkPerformanceBudgets(")) files.push(name);
  }
  return files;
}

export function otherMachine(machine: {
  model: string;
  dockerCpus: number;
}): string | undefined {
  const { model, dockerCpus, adr } = REFERENCE_MACHINE;
  if (machine.model === model && machine.dockerCpus === dockerCpus)
    return undefined;
  return `The limits hold for ${model} with ${dockerCpus} Docker CPUs (${adr}). This machine is ${machine.model} with ${machine.dockerCpus} Docker CPUs. For the timings without the limits, run pnpm e2e --project=desktop <files>.`;
}
