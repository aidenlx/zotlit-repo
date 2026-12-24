import type { Network } from "#model.ts";
import { expect, it } from "vitest";

import { chooseNetwork, GPU_START_LINES } from "./backend.ts";

import { COLUMNS } from "#features.ts";

const linesOf = (count: number) => new Float32Array(count * COLUMNS);
const giving =
  (logit: number): Network =>
  (windows) =>
    windows.map(({ length }) => new Float32Array(length / COLUMNS).fill(logit));

it.each([
  {
    failure: "does not start",
    start: async (): Promise<Network> => {
      throw new DOMException("", "GPUPipelineError");
    },
    errors: "GPUPipelineError",
  },
  {
    failure: "is lost",
    start: async (): Promise<Network> => async () => {
      throw new DOMException("", "AbortError");
    },
    errors: "AbortError",
  },
])(
  "computes the same PDF and the next ones on the CPU when the GPU $failure",
  async ({ start, errors }) => {
    let starts = 0;
    const networkOf = chooseNetwork(giving(0), () => {
      starts++;
      return start();
    });
    const pdfs = [networkOf(GPU_START_LINES), networkOf(1)];
    const book = [linesOf(GPU_START_LINES)];
    const logits = [await pdfs[0]!.network(book), await pdfs[1]!.network(book)];
    expect(logits.map(([window]) => window![0])).toEqual([0, 0]);
    expect(pdfs[1]!.backend()).toMatchObject({
      kind: "cpu",
      gpuFailure: { errors },
    });
    expect(starts).toBe(1);
  },
);
