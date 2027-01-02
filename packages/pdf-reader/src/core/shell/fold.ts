import type { PageChangeCause } from "#/core/types.ts";

import type { ShellEvent } from "./machine.ts";

export function readingDistance(from: number, to: number, end: number): number {
  const onPaper = (top: number) => Math.max(0, Math.min(top, end));
  return onPaper(to) - onPaper(from);
}

export class Fold {
  #lastTouch = -Infinity;
  #distance = 0;

  touch(now: number): void {
    this.#lastTouch = now;
  }

  reset(): void {
    this.#lastTouch = -Infinity;
    this.#distance = 0;
  }

  scroll(
    by: number,
    now: number,
    cause: PageChangeCause | "selection" = "user",
  ): ShellEvent | null {
    if (
      cause !== "user" ||
      now - this.#lastTouch > 2500 ||
      Math.abs(by) > 400
    ) {
      this.reset();
      return null;
    }
    if (by === 0) return null;
    const before =
      Math.sign(by) === Math.sign(this.#distance) ? this.#distance : 0;
    this.#distance = before + by;
    if (before < 28 && this.#distance >= 28)
      return { type: "read-down", touch: true };
    if (before > -36 && this.#distance <= -36) return { type: "read-up" };
    return null;
  }
}
