import type { ReaderHost } from "#/core/host.ts";
import type { Observable } from "#/core/types.ts";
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

  run<A>(
    phase: string,
    callback: () => A,
    isCurrent: () => boolean = () => true,
  ): A | undefined {
    try {
      const answer = callback();
      if (Predicate.isPromiseLike(answer)) {
        answer.then(undefined, (error: unknown) => {
          if (this.#live && isCurrent()) this.fail(phase, error);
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

export interface ListenerOwner {
  readonly fence: Fence;
  readonly offs: Set<() => void>;
}

export function fencedObservable<T>(
  source: Observable<T>,
  phase: string,
  liveOwner: () => ListenerOwner | null,
): Observable<T> {
  return {
    get: () => source.get(),
    subscribe: (listener) => {
      const owner = liveOwner();
      if (!owner) return () => {};
      const { fence, offs } = owner;
      const off = source.subscribe((value, previous) => {
        if (fence.live) fence.run(phase, () => listener(value, previous));
      });
      offs.add(off);
      return () => {
        offs.delete(off);
        off();
      };
    },
  };
}
