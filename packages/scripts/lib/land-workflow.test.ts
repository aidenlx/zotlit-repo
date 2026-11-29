import { describe, expect, it } from "vitest";

import { landWorkflowProblems } from "./land-workflow.ts";

const TRIGGERS = `on:
  workflow_run:
    workflows: [Record PR]
    types: [completed]
  pull_request_target:
    types: [edited, ready_for_review]
`;

function workflow({
  marker = '"<!-- zotlit-land: after-ci -->"',
  match = '*"$MARKER"*) ;;',
  triggers = TRIGGERS,
  check = "Record PR tests",
} = {}): string {
  return `name: Land verified commits
${triggers}jobs:
  inputs:
    runs-on: ubuntu-latest
    steps:
      - name: Pick the record PR
        env:
          CHECK: ${check}
          MARKER: ${marker}
        run: |
          case "$body" in
            ${match}
            *) exit 0 ;;
          esac
`;
}

describe("landWorkflowProblems", () => {
  it("accepts the marker that pnpm land --after-ci writes", () => {
    expect(landWorkflowProblems(workflow())).toEqual([]);
  });

  it("reports a marker that pnpm land --after-ci does not write", () => {
    expect(
      landWorkflowProblems(workflow({ marker: '"<!-- land: after-ci -->"' })),
    ).toEqual([
      expect.stringContaining('the steps set "<!-- land: after-ci -->"'),
    ]);
  });

  it("reports a step that sets the marker and does not match the body against it", () => {
    expect(
      landWorkflowProblems(workflow({ match: '*"after-ci"*) ;;' })),
    ).toEqual([
      expect.stringContaining('match the record PR body against *"$MARKER"*'),
    ]);
  });

  it("reports a workflow with no marker", () => {
    expect(
      landWorkflowProblems(
        `name: Land\n${TRIGGERS}jobs:\n  land:\n    steps: []\n`,
      ),
    ).toEqual([expect.stringContaining("no step sets MARKER")]);
  });

  it("reports a check name that the land does not wait for", () => {
    expect(landWorkflowProblems(workflow({ check: "Tests" }))).toEqual([
      expect.stringContaining('set env CHECK to "Record PR tests"'),
    ]);
  });

  it("reports a workflow that starts only on a new CI result, so a record PR marked after its CI passed never lands", () => {
    expect(
      landWorkflowProblems(
        workflow({
          triggers:
            "on:\n  workflow_run:\n    workflows: [Record PR]\n    types: [completed]\n",
        }),
      ),
    ).toEqual([
      expect.stringContaining(
        "pull_request_target with the types edited and ready_for_review",
      ),
    ]);
  });
});
