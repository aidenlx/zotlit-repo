import { expect, it } from "vitest";

import { otherMachine, REFERENCE_MACHINE } from "./performance-mode.ts";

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
