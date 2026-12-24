import type { Network } from "#model.ts";
import { expect, it } from "vitest";

import { chooseNetwork, GPU_START_LINES } from "./backend.ts";

import { COLUMNS } from "#features.ts";

const linesOf = (count: number) => new Float32Array(count * COLUMNS);
const giving =
  (logit: number): Network =>
  (windows) =>
    windows.map(({ length }) => new Float32Array(length / COLUMNS).fill(logit));

it("starts the GPU one time, after the PDFs together have enough lines", async () => {
  let starts = 0;
  const { network, lastBackend } = chooseNetwork(giving(0), async () => {
    starts++;
    return giving(1);
  });
  const paper = [linesOf(GPU_START_LINES / 2)];
  const first = await network(paper);
  expect([first[0]![0], lastBackend()]).toEqual([0, { kind: "cpu" }]);

  const second = await network(paper);
  await network(paper);
  expect([second[0]![0], lastBackend(), starts]).toEqual([
    1,
    { kind: "gpu" },
    1,
  ]);
});

it.each([
  {
    failure: "does not start",
    start: async (): Promise<Network> => {
      throw new Error("No GPU adapter");
    },
    message: "No GPU adapter",
  },
  {
    failure: "is lost",
    start: async (): Promise<Network> => async () => {
      throw new Error("The GPU device is lost");
    },
    message: "The GPU device is lost",
  },
])(
  "computes the same PDF and the next ones on the CPU when the GPU $failure",
  async ({ start, message }) => {
    let starts = 0;
    const { network, lastBackend } = chooseNetwork(giving(0), () => {
      starts++;
      return start();
    });
    const book = [linesOf(GPU_START_LINES)];
    const logits = [await network(book), await network(book)];
    expect(logits.map(([window]) => window![0])).toEqual([0, 0]);
    expect(lastBackend()).toEqual({
      kind: "cpu",
      gpuFailure: new Error(message),
    });
    expect(starts).toBe(1);
  },
);
