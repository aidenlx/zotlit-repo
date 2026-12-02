export class DrawLatch<T> {
  readonly #current: () => T;
  #drawn: T | undefined = undefined;
  #holds = 0;
  #waits: (() => void)[] = [];

  constructor(current: () => T) {
    this.#current = current;
  }

  drew(value: T): void {
    this.#drawn = value;
    if (this.#done()) this.release();
  }

  hold(): () => void {
    this.#holds += 1;
    return () => {
      this.#holds -= 1;
      if (this.#done()) this.release();
    };
  }

  drawn(): Promise<void> {
    if (this.#done()) return Promise.resolve();
    return new Promise((resolve) => this.#waits.push(resolve));
  }

  release(): void {
    const waits = this.#waits;
    this.#waits = [];
    for (const resolve of waits) resolve();
  }

  #done(): boolean {
    return this.#holds === 0 && this.#drawn === this.#current();
  }
}
