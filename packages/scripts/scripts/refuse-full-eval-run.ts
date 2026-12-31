import { refuseFullRun } from "@zotlit/config/focused-run";

export function globalSetup(): void {
  refuseFullRun({
    command: "pnpm test:eval-runtime",
    reason: "This run starts all the test files of skills/zotlit-query/evals.",
    instead:
      "node --import ./packages/config/sql-register.ts --test skills/zotlit-query/evals/<name>.test.mjs",
  });
}
