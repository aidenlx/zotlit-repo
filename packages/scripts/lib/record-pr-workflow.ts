import { parse } from "yaml";

import { verifyHalf } from "#gate-halves";
import { GATE_SHARD_FLAG } from "#gate-shards";
import { LAND_CI_CHECK, LAND_CI_TIMEOUT_MINUTES, LAND_CI_WAIT_MS } from "#land";

const MINUTE = 60_000;
const CHECK_MARGIN_MS = 5 * MINUTE;

const SHARD_RUN = `${verifyHalf("pr").join(" ")} ${GATE_SHARD_FLAG}=\${{ matrix.shard }}/\${{ strategy.job-total }}`;

interface WorkflowJob {
  name?: string;
  needs?: string | string[];
  if?: string;
  strategy?: { "fail-fast"?: boolean; matrix?: { shard?: number[] } };
  "timeout-minutes"?: number;
  "continue-on-error"?: unknown;
  steps?: WorkflowStep[];
}

interface WorkflowStep {
  env?: Record<string, string>;
  run?: string;
  if?: unknown;
  "continue-on-error"?: unknown;
}

export function recordPrProblems(text: string): string[] {
  const workflow = parse(text) as { jobs?: Record<string, WorkflowJob> };
  const jobs = Object.entries(workflow.jobs ?? {});
  const gate = jobs.find(([, each]) => each.name === LAND_CI_CHECK)?.[1];
  const others = jobs.filter(([, each]) => each !== gate);
  const shards = others.filter(([, each]) =>
    (each.steps ?? []).some((step) => step.run?.includes("pnpm verify")),
  );
  const [shard] = shards;
  if (!gate || !shard || shards.length !== 1) {
    return [
      `it must have one job that runs the shards, and one named "${LAND_CI_CHECK}" (LAND_CI_CHECK in lib/land.ts); it has ${jobs.map(([id, each]) => `"${each.name ?? id}"`).join(", ") || "none"}`,
    ];
  }
  const [shardId, job] = shard;
  const problems: string[] = [];
  const result = `\${{ needs.${shardId}.result }}`;
  const steps = gate.steps ?? [];
  const needs = [gate.needs ?? []].flat();
  if (
    !needs.includes(shardId) ||
    gate.if !== "always()" ||
    !steps.some(
      (step) =>
        step.env?.RESULT === result &&
        step.run?.trim() === 'test "$RESULT" = success',
    )
  ) {
    problems.push(
      `"${LAND_CI_CHECK}" must need "${shardId}", run \`if: always()\`, and have one step that fails unless ${result} is success`,
    );
  }
  const unread = others
    .map(([id]) => id)
    .filter(
      (id) =>
        id !== shardId &&
        !(
          needs.includes(id) &&
          steps.some((step) =>
            Object.values(step.env ?? {}).includes(
              `\${{ needs.${id}.result }}`,
            ),
          )
        ),
    );
  if (unread.length > 0) {
    problems.push(
      `"${LAND_CI_CHECK}" must need each other job and read its result in a step, so that its failure fails the check; it does not for ${unread.map((id) => `"${id}"`).join(", ")}`,
    );
  }
  const indexes = job.strategy?.matrix?.shard ?? [];
  if (indexes.length === 0 || indexes.some((index, at) => index !== at + 1)) {
    problems.push(
      `its shards must count from 1 without a gap; they are ${indexes.join(", ") || "not set"}`,
    );
  }
  if (job.strategy?.["fail-fast"] !== false) {
    problems.push(
      "its shards must set `fail-fast: false`, so that a rerun of the failed shard is enough",
    );
  }
  const timeouts = [job["timeout-minutes"], gate["timeout-minutes"]];
  const timeout = timeouts.reduce<number>(
    (sum, each) => sum + (each ?? Number.NaN),
    0,
  );
  if (timeout !== LAND_CI_TIMEOUT_MINUTES) {
    problems.push(
      `its jobs' timeout-minutes are ${timeouts.map((each) => each ?? "not set").join(" + ")}, which do not add up to ${LAND_CI_TIMEOUT_MINUTES} (LAND_CI_TIMEOUT_MINUTES in lib/land.ts)`,
    );
  }
  if (LAND_CI_WAIT_MS - LAND_CI_TIMEOUT_MINUTES * MINUTE < CHECK_MARGIN_MS) {
    problems.push(
      "LAND_CI_WAIT_MS in lib/land.ts must be at least 5 min longer than the jobs' timeouts",
    );
  }
  const verifySteps = (job.steps ?? []).filter((step) =>
    step.run?.includes("pnpm verify"),
  );
  if (
    [gate, ...others.map(([, each]) => each), ...verifySteps, ...steps].some(
      (each) => each["continue-on-error"] !== undefined,
    )
  ) {
    problems.push(
      "its jobs, their verify step and the check's step must not set `continue-on-error`, which hides a failed test",
    );
  }
  if ([...verifySteps, ...steps].some((each) => each.if !== undefined)) {
    problems.push(
      "the verify step of its jobs and the check's step must not set `if`, which can skip them",
    );
  }
  const runs = verifySteps.map((step) => step.run?.trim());
  if (runs.length !== 1 || runs[0] !== SHARD_RUN) {
    problems.push(
      `each shard must run \`${SHARD_RUN}\` once (lib/gate-shards.ts); it runs ${runs.map((each) => `\`${each}\``).join(", ") || "no pnpm verify"}`,
    );
  }
  return problems;
}
