export type Outcome = "killed" | "error" | "timeout" | "survived";

export function outcomeOf(run: {
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  readonly failed: number | undefined;
}): Outcome {
  if (run.timedOut) return "timeout";
  if (run.exitCode === null || run.exitCode > 128) return "error";
  if (run.exitCode === 0 && run.failed === 0) return "survived";
  return run.failed !== undefined && run.failed > 0 ? "killed" : "error";
}
