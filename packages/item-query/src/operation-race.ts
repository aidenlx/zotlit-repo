import type { WorkMeter } from "./work-budget.ts";

export type Steps<T> = Generator<number, T>;

// Each yield pays for one turn. Date overlap has no key, so the index can
// retire and leave the scan at its current position.
export function race<T>(
  work: WorkMeter | undefined,
  scan: Steps<T>,
  index: Steps<T | undefined>,
): T {
  let units = 0;
  let retired = false;
  for (;;) {
    work?.charge(units);
    const left = scan.next();
    if (left.done) return left.value;
    if (retired) {
      units = left.value;
      continue;
    }
    work?.charge(left.value);
    const right = index.next();
    if (!right.done) units = right.value;
    else if (right.value !== undefined) return right.value;
    else {
      retired = true;
      units = 0;
    }
  }
}
