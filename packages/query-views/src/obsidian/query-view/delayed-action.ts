export interface TimerHost {
  readonly setTimeout: (callback: () => void, delay: number) => number;
  readonly clearTimeout: (id: number) => void;
}

export class DelayedAction {
  readonly #delay: number;
  #timer: { readonly id: number; readonly host: TimerHost } | null = null;

  constructor(delay: number) {
    this.#delay = delay;
  }

  schedule(host: TimerHost, action: () => void): void {
    this.cancel();
    const id = host.setTimeout(() => {
      if (this.#timer?.id !== id) return;
      this.#timer = null;
      action();
    }, this.#delay);
    this.#timer = { id, host };
  }

  /** Keeps a pending action and its time, so a series of calls runs once in each delay. */
  scheduleFirst(host: TimerHost, action: () => void): void {
    if (this.#timer?.host !== host) this.schedule(host, action);
  }

  cancel(): void {
    const timer = this.#timer;
    if (timer === null) return;
    timer.host.clearTimeout(timer.id);
    this.#timer = null;
  }
}
