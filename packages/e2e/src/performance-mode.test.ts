import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
    await mkdir(join(folder, "walk"));
    await writeFile(join(folder, "index.e2e.ts"), budget);
    await writeFile(join(folder, "walk", "docs.e2e.ts"), budget);
    await writeFile(join(folder, "reader.e2e.ts"), "expect(1).toBe(1);");
    await writeFile(join(folder, "performance-mode.ts"), budget);
    expect(await performanceFiles(folder)).toEqual([
      "index.e2e.ts",
      join("walk", "docs.e2e.ts"),
    ]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it.each(["paired-query.e2e.ts", "measure.ts"])(
  "refuses a limit in %s, which the performance run does not run",
  async (name) => {
    const folder = await mkdtemp(join(tmpdir(), "performance-files-"));
    try {
      const budget =
        "checkPerformanceBudgets(() => expect(ms).toBeLessThan(1));";
      await writeFile(join(folder, "index.e2e.ts"), budget);
      await writeFile(join(folder, name), budget);
      await expect(performanceFiles(folder)).rejects.toThrow(
        `${name} call checkPerformanceBudgets`,
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  },
);

it("finds no limit of the journeys outside a desktop journey file", async () => {
  expect(await performanceFiles(import.meta.dirname)).toContain(
    "citation-index.e2e.ts",
  );
});
