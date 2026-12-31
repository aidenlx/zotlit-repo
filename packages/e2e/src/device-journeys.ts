import type { TestProject } from "vitest/node";
import { $ } from "zx";

import type {
  JourneyRunner,
  VitestSelection,
} from "@zotlit/config/focused-run";
import { refuseFullRun, unfocusedJourneyRun } from "@zotlit/config/focused-run";

export async function prepareDeviceJourneys(
  { vitest }: TestProject,
  {
    runner,
    held = false,
    task,
  }: {
    runner: JourneyRunner;
    held?: boolean;
    task: readonly string[];
  },
): Promise<void> {
  const { filenamePattern = [] }: VitestSelection = vitest;
  const unfocused = unfocusedJourneyRun(runner, {
    files: filenamePattern,
    testName: vitest.config.testNamePattern,
    held,
  });
  if (unfocused) refuseFullRun(unfocused);
  await $({
    cwd: import.meta.dirname,
    stdio: "inherit",
  })`pnpm exec turbo run ${task} --output-logs=errors-only`;
}
