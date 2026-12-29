import type { Target, UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";

export function deviceDisk(seed: readonly UnsentAnnotation[] = []) {
  const records = new Map<string, UnsentAnnotation>();
  const idOf = (target: Target, key: string) => `${target}/${key}`;
  for (const record of seed) records.set(idOf(record.target, record.key), record);
  let next: (() => Promise<void> | void) | null = null;
  const disk = {
    full: false,
    refuseNextWrite(): void {
      next = () => Promise.reject(new Error("The disk did not store it"));
    },
    /** Gives the function that ends the next write with a failure. */
    holdNextWrite(): () => void {
      const { promise, reject } = Promise.withResolvers<void>();
      next = () => promise;
      return () => reject(new Error("The disk did not store it"));
    },
    holdWrites(): () => void {
      const { promise, resolve } = Promise.withResolvers<void>();
      disk.writing = () => promise;
      return () => {
        disk.writing = async () => {};
        resolve();
      };
    },
    writing: async () => {},
    /** Each record that was given to the disk, also one that it did not store. */
    given: [] as UnsentAnnotation[],
    records: () => [...records.values()],
    open: async (): Promise<UnsentStore> => {
      let closed = false;
      const write = async (change: () => void) => {
        if (closed) throw new Error("The store is closed");
        if (disk.full) throw new Error("The disk is full");
        const answer = next;
        next = null;
        await answer?.();
        await disk.writing();
        change();
      };
      return {
        all: async () => structuredClone([...records.values()]),
        put: (...changed) => {
          disk.given.push(...structuredClone(changed));
          return write(() => {
            for (const record of changed)
              records.set(
                idOf(record.target, record.key),
                structuredClone(record),
              );
          });
        },
        remove: (target, key) =>
          write(() => records.delete(idOf(target, key))),
        [Symbol.dispose]() {
          closed = true;
        },
      };
    },
  };
  return disk;
}
