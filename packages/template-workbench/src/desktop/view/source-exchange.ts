export interface SourceReadAttempt<File extends object> {
  readonly file: File;
  readonly revision: number;
  readonly baseline: string | null;
}

export type SourceArrival = "ignored" | "pending" | "apply";

export class WorkbenchSourceExchange<File extends object> {
  #revision = 0;
  #initialRead: object | null = null;
  #pendingSource: string | null = null;
  #receiving = false;
  #clearing = false;

  get receiving(): boolean {
    return this.#receiving;
  }

  get revision(): number {
    return this.#revision;
  }

  get clearing(): boolean {
    return this.#clearing;
  }

  changed(): void {
    this.#revision++;
  }

  beginRead(initial: boolean): object {
    const visit = {};
    if (initial) this.#initialRead = visit;
    return visit;
  }

  finishRead(visit: object): void {
    if (this.#initialRead !== visit) return;
    this.#initialRead = null;
    this.#pendingSource = null;
  }

  receive(options: {
    readonly enabled: boolean;
    readonly file: File;
    readonly currentFile: File | null;
    readonly source: string;
    readonly currentSource: string;
  }): SourceArrival {
    const { enabled, file, currentFile, source, currentSource } = options;
    if (!enabled || file !== currentFile) return "ignored";
    if (this.#initialRead !== null) {
      this.#pendingSource = source;
      return "pending";
    }
    return source === currentSource ? "ignored" : "apply";
  }

  resetSource(input: string, peerSource: string | null): string {
    const source = this.#pendingSource ?? peerSource ?? input;
    this.#pendingSource = null;
    return source;
  }

  attempt(file: File, baseline: string | null): SourceReadAttempt<File> {
    return { file, revision: this.#revision, baseline };
  }

  isStale(
    attempt: SourceReadAttempt<File>,
    current: {
      readonly stopped: boolean;
      readonly file: File | null;
      readonly baseline: string | null;
    },
  ): boolean {
    return (
      current.stopped ||
      attempt.file !== current.file ||
      attempt.revision !== this.#revision ||
      attempt.baseline !== current.baseline
    );
  }

  retryReset(attempt: SourceReadAttempt<File>, reset: boolean): boolean {
    return attempt.revision === this.#revision ? reset : false;
  }

  receiveSource<A>(apply: () => A): A {
    this.#receiving = true;
    try {
      return apply();
    } finally {
      this.#receiving = false;
    }
  }

  clear<A>(run: () => A): A {
    this.#clearing = true;
    try {
      return run();
    } finally {
      this.#clearing = false;
    }
  }
}
