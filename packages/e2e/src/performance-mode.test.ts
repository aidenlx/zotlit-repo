import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import {
  otherMachine,
  performanceFiles,
  REFERENCE_MACHINE,
} from "./performance-mode.ts";

it("accepts the reference machine", () => {
  expect(otherMachine(REFERENCE_MACHINE)).toBeUndefined();
});

it.each([
  { model: "Mac15,3", dockerCpus: REFERENCE_MACHINE.dockerCpus },
  { model: REFERENCE_MACHINE.model, dockerCpus: 4 },
])("names the machine that the limits do not hold for: %o", (machine) => {
  expect(otherMachine(machine)).toContain(
    `This machine is ${machine.model} with ${machine.dockerCpus} Docker CPUs`,
  );
});

it("runs each desktop journey file that enforces a limit", async () => {
  const folder = await mkdtemp(join(tmpdir(), "performance-files-"));
  try {
    const budget = "checkPerformanceBudgets(() => expect(ms).toBeLessThan(1));";
    await writeFile(join(folder, "index.e2e.ts"), budget);
    await writeFile(join(folder, "paired-query.e2e.ts"), budget);
    await writeFile(join(folder, "reader.e2e.ts"), "expect(1).toBe(1);");
    await writeFile(join(folder, "measure.ts"), budget);
    expect(await performanceFiles(folder)).toEqual(["index.e2e.ts"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
