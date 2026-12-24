import type { Network } from "#model.ts";

import type { FailureFacts } from "@zotlit/shared/log-text";
import { failureFacts } from "@zotlit/shared/log-text";

import { COLUMNS } from "#features.ts";

export const GPU_START_LINES = 8000;

export type Backend =
  | { readonly kind: "cpu"; readonly gpuFailure?: FailureFacts }
  | { readonly kind: "gpu" };

export interface ChosenNetwork {
  readonly network: Network;
  readonly lastBackend: () => Backend;
}

export function chooseNetwork(
  cpu: Network,
  startGpu: () => Promise<Network>,
): ChosenNetwork {
  let linesOfAllPdfs = 0;
  let gpu: Promise<Network> | undefined;
  let backend: Backend = { kind: "cpu" };
  return {
    lastBackend: () => backend,
    network: async (windows) => {
      for (const window of windows) linesOfAllPdfs += window.length / COLUMNS;
      if (linesOfAllPdfs >= GPU_START_LINES && !("gpuFailure" in backend))
        try {
          gpu ??= startGpu();
          const network = await gpu;
          const logits = await network(windows);
          backend = { kind: "gpu" };
          return logits;
        } catch (error) {
          backend = { kind: "cpu", gpuFailure: failureFacts(error) };
        }
      return cpu(windows);
    },
  };
}
