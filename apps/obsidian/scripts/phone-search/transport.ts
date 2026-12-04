import type { FootprintSample } from "./report.ts";

export interface EvalAnswer {
  readonly status: number | null;
  readonly stdout: string;
}

export interface WorkerSample {
  readonly longestStopMs: number | null;
  readonly heapPeakMiB: number | null;
  readonly wasmMiB: number | null;
}

export interface PhoneTransport {
  readonly memory: string;
  readonly lock: string;
  readonly host: (port: number) => Promise<string>;
  readonly evaluate: (file: string, seconds: number) => Promise<EvalAnswer>;
  readonly relaunch: () => Promise<void>;
  readonly monitor: (
    log: string,
    seconds: number,
  ) => { readonly stop: () => void };
  readonly samples: (log: string) => FootprintSample[];
  readonly close: () => Promise<void>;
  readonly ime?: (
    opening: string,
    query: string,
    everyMs: number,
  ) => Promise<void>;
  readonly worker?: (
    name: string,
  ) => Promise<{ readonly stop: () => Promise<WorkerSample> }>;
}
