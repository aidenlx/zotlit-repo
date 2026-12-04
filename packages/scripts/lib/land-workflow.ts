import { parse } from "yaml";

import { LAND_AFTER_CI_MARKER, LAND_CI_CHECK } from "#land";

interface WorkflowStep {
  env?: Record<string, string>;
  run?: string;
}

const MARKED_TYPES = ["edited", "ready_for_review"];

export function landWorkflowProblems(text: string): string[] {
  const workflow = parse(text) as {
    on?: { pull_request_target?: { types?: string[] } };
    jobs?: Record<string, { steps?: WorkflowStep[] }>;
  };
  const types = workflow.on?.pull_request_target?.types ?? [];
  const problems = MARKED_TYPES.every((type) => types.includes(type))
    ? []
    : [
        `it must start on pull_request_target with the types ${MARKED_TYPES.join(" and ")}, so that a record PR marked by pnpm land --after-ci after its CI check passed still lands`,
      ];
  const steps = Object.values(workflow.jobs ?? {}).flatMap(
    (job) => job.steps ?? [],
  );
  const pick = steps.filter((step) => step.env?.MARKER !== undefined);
  const marker = pick[0]?.env?.MARKER;
  if (
    pick.length === 1 &&
    marker === LAND_AFTER_CI_MARKER &&
    pick[0]?.run?.includes('*"$MARKER"*')
  ) {
    return pick[0].env?.CHECK === LAND_CI_CHECK
      ? problems
      : [
          ...problems,
          `the step that sets MARKER must set env CHECK to "${LAND_CI_CHECK}" (LAND_CI_CHECK in lib/land.ts)`,
        ];
  }
  return [
    ...problems,
    `one step must set env MARKER to "${LAND_AFTER_CI_MARKER}" (LAND_AFTER_CI_MARKER in lib/land.ts) and match the record PR body against *"$MARKER"*; ${pick.length === 0 ? "no step sets MARKER" : `the steps set ${pick.map((step) => `"${step.env?.MARKER}"`).join(", ")}`}`,
  ];
}
