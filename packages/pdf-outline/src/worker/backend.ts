import type { Network } from "#model.ts";

import type { FailureFacts } from "@zotlit/shared/log-text";
import { failureFacts } from "@zotlit/shared/log-text";

export const GPU_START_LINES = 8000;

export type Backend =
  | { readonly kind: "cpu"; readonly gpuFailure?: FailureFacts }
  | { readonly kind: "gpu" };

export interface NetworkOfPdf {
  readonly network: Network;
  readonly backend: () => Backend;
}

export function chooseNetwork(
  cpu: Network,
  startGpu: () => Promise<Network>,
): (linesOfPdf: number) => NetworkOfPdf {
  let linesOfAllPdfs = 0;
  let gpu: Promise<Network> | undefined;
  let gpuFailure: FailureFacts | undefined;
  return (linesOfPdf) => {
    linesOfAllPdfs += linesOfPdf;
    let usedGpu = false;
    return {
      backend: () =>
        usedGpu
          ? { kind: "gpu" }
          : { kind: "cpu", ...(gpuFailure && { gpuFailure }) },
      network: async (windows) => {
        if (linesOfAllPdfs >= GPU_START_LINES && !gpuFailure)
          try {
            gpu ??= startGpu();
            const network = await gpu;
            const logits = await network(windows);
            usedGpu = true;
            return logits;
          } catch (error) {
            gpuFailure = failureFacts(error);
          }
        return cpu(windows);
      },
    };
  };
}
