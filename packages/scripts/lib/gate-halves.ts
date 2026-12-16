export type GateHalf = "local" | "pr";

const GATE_STEPS = {
  Format: "local",
  "Generated artifacts": "local",
  "Vendored sources": "local",
  Lint: "local",
  "Shared packages": "local",
  "Snapshot size": "local",
  "Agent guides": "local",
  Test: "pr",
  Bundle: "pr",
} as const satisfies Record<string, GateHalf>;

export type GateStep = keyof typeof GATE_STEPS;

const AGENT_DOCS_STEPS: ReadonlySet<GateStep> = new Set([
  "Format",
  "Agent guides",
]);
const LINT_COVERS: ReadonlySet<GateStep> = new Set(["Agent guides"]);

export function gateSteps(
  half: GateHalf,
  { agentDocsOnly = false }: { agentDocsOnly?: boolean } = {},
): GateStep[] {
  return (Object.keys(GATE_STEPS) as GateStep[]).filter(
    (step) =>
      GATE_STEPS[step] === half &&
      (agentDocsOnly ? AGENT_DOCS_STEPS.has(step) : !LINT_COVERS.has(step)),
  );
}
