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

export function otherMachine(machine: {
  model: string;
  dockerCpus: number;
}): string | undefined {
  const { model, dockerCpus, adr } = REFERENCE_MACHINE;
  if (machine.model === model && machine.dockerCpus === dockerCpus)
    return undefined;
  return `The limits hold for ${model} with ${dockerCpus} Docker CPUs (${adr}). This machine is ${machine.model} with ${machine.dockerCpus} Docker CPUs. For the timings without the limits, run pnpm e2e --project=desktop <files>.`;
}
