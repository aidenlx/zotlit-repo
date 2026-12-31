import type { BatchFailure } from "#obsidian/batch/batch-run.ts";

import type {
  BatchClassifyControls,
  BatchManifest,
  BatchModalOptions,
  BatchProfileChoice,
  BatchRunResult,
} from "./types.ts";

import { makeStopRequest } from "#obsidian/batch/batch-run.ts";

export type BatchRunEnd =
  | { readonly kind: "finished"; readonly summary: string }
  /** The dialog closed during the run, so only a notice can show the summary. */
  | { readonly kind: "dismissed"; readonly summary: string }
  | { readonly kind: "failed"; readonly error: unknown };

export type BatchSessionOptions = Pick<
  BatchModalOptions,
  "onClassify" | "onRun"
> & {
  readonly text: Pick<BatchModalOptions["text"], "runSummary">;
};

type RowStatus = "done" | "skipped" | "failed";

/** The steps of one batch: classify, choose Profiles, run, and stop. */
export class BatchSession {
  readonly finalStatus = new Map<number, RowStatus>();
  readonly failures: BatchFailure[] = [];
  readonly #options: BatchSessionOptions;
  readonly #classifyAbort = new AbortController();
  #stopRun: (() => void) | undefined;
  #isChoosing = false;
  #isDismissed = false;

  constructor(options: BatchSessionOptions) {
    this.#options = options;
  }

  get isDismissed(): boolean {
    return this.#isDismissed;
  }

  get canRun(): boolean {
    return !this.#isChoosing && !this.#isDismissed;
  }

  classify(progress: Omit<BatchClassifyControls, "signal">): Promise<BatchManifest> {
    return this.#options.onClassify({
      ...progress,
      signal: this.#classifyAbort.signal,
    });
  }

  async choose(choice: Pick<BatchProfileChoice, "choose">): Promise<void> {
    this.#isChoosing = true;
    try {
      await choice.choose();
    } finally {
      this.#isChoosing = false;
    }
  }

  async run(
    onSettled: (id: number, status: RowStatus, failure?: BatchFailure) => void,
  ): Promise<BatchRunEnd> {
    const { stop, request } = makeStopRequest();
    this.#stopRun = request;
    let result: BatchRunResult;
    try {
      result = await this.#options.onRun({
        onItemSettled: (event) => {
          this.finalStatus.set(event.id, event.status);
          const failure = event.status === "failed" ? event.failure : undefined;
          if (failure) this.failures.push(failure);
          onSettled(event.id, event.status, failure);
        },
        stop,
      });
    } catch (error) {
      return { kind: "failed", error };
    } finally {
      this.#stopRun = undefined;
    }
    return {
      kind: this.#isDismissed ? "dismissed" : "finished",
      summary: this.#options.text.runSummary(result, {
        cancelled: result.cancelled,
        aborted: this.#isDismissed,
      }),
    };
  }

  stop(): void {
    this.#stopRun?.();
  }

  dismiss(): void {
    this.#isDismissed = true;
    this.#classifyAbort.abort();
    this.stop();
  }
}
