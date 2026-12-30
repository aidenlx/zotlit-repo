import type { ReaderHost } from "#/core/host.ts";
import * as Predicate from "effect/Predicate";

interface FenceOptions {
  readonly extension: string | null;
  readonly report: ReaderHost["report"];
  readonly onFailure: () => void;
}

export class Fence {
  readonly #options: FenceOptions;
  #live = true;

  constructor(options: FenceOptions) {
    this.#options = options;
  }

  get extension(): string | null {
    return this.#options.extension;
  }

  get live(): boolean {
    return this.#live;
  }

  end(): void {
    this.#live = false;
  }

  run<A>(phase: string, callback: () => A): A | undefined {
    try {
      const answer = callback();
      if (Predicate.isPromiseLike(answer)) {
        answer.then(undefined, (error: unknown) => {
          if (this.#live) this.fail(phase, error);
        });
      }
      return answer;
    } catch (error) {
      this.fail(phase, error);
      return undefined;
    }
  }

  fail(phase: string, error: unknown): void {
    const { extension, report, onFailure } = this.#options;
    report(error, extension === null ? { phase } : { extension, phase });
    onFailure();
  }
}
