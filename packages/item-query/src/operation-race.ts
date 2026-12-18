import type { WorkMeter } from "./work-budget.ts";

export type Steps<T> = Generator<number, T>;

export function race<T>(
  work: WorkMeter | undefined,
  scan: Steps<T>,
  index: Steps<T | undefined>,
): T {
  let units = 0;
  let indexRetired = false;
  for (;;) {
    work?.charge(units);
    const scanStep = scan.next();
    if (scanStep.done) return scanStep.value;
    if (indexRetired) {
      units = scanStep.value;
      continue;
    }
    work?.charge(scanStep.value);
    const indexStep = index.next();
    if (!indexStep.done) units = indexStep.value;
    else if (indexStep.value !== undefined) return indexStep.value;
    else {
      indexRetired = true;
      units = 0;
    }
  }
}
