import type { Target, UnsentAnnotation } from "#core/unsent-annotation/model.ts";
import type { UnsentStore } from "#core/unsent-annotation/store.ts";

export function deviceDisk(seed: readonly UnsentAnnotation[] = []) {
  const records = new Map<string, UnsentAnnotation>();
  const idOf = (target: Target, key: string) => `${target}/${key}`;
  for (const record of seed) records.set(idOf(record.target, record.key), record);
  const disk = {
    full: false,
    writing: async () => {},
    records: () => [...records.values()],
    open: async (): Promise<UnsentStore> => {
      const write = async (change: () => void) => {
        if (disk.full) throw new Error("The disk is full");
        await disk.writing();
        change();
      };
      return {
        all: async () => structuredClone([...records.values()]),
        put: (...changed) =>
          write(() => {
            for (const record of changed)
              records.set(
                idOf(record.target, record.key),
                structuredClone(record),
              );
          }),
        remove: (target, key) =>
          write(() => records.delete(idOf(target, key))),
        [Symbol.dispose]() {},
      };
    },
  };
  return disk;
}
