export function changeSignal() {
  const waiters = new Set<() => void>();
  const until = (holds: () => boolean): Promise<void> =>
    new Promise((resolve) => {
      const check = () => {
        if (!holds()) return;
        waiters.delete(check);
        resolve();
      };
      waiters.add(check);
      check();
    });
  return {
    notify: (): void => {
      for (const check of waiters) check();
    },
    until,
    untilPasses: (assertion: () => void): Promise<void> =>
      until(() => {
        try {
          assertion();
          return true;
        } catch {
          return false;
        }
      }),
  };
}

const recordings = new WeakMap<object, ReturnType<typeof changeSignal>>();

function recording(values: object): ReturnType<typeof changeSignal> {
  let signal = recordings.get(values);
  if (!signal) recordings.set(values, (signal = changeSignal()));
  return signal;
}

export function record<A>(values: A[]): (value: A) => void {
  return (value) => {
    values.push(value);
    recording(values).notify();
  };
}

export function recorded(
  values: object,
  assertion: () => void,
): Promise<void> {
  return recording(values).untilPasses(assertion);
}

export function reached(values: readonly unknown[], count: number): Promise<void> {
  return recording(values).until(() => values.length >= count);
}
