import type { ReaderHost } from "#/core/index.ts";

import type { DeviceStorageSource } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";

/** Obsidian removes the key of a falsy value, so each value is stored in an object. */
export function hostStorage(
  source: DeviceStorageSource,
  prefix: string,
): ReaderHost["storage"] {
  return {
    get: (key) =>
      (source.loadLocalStorage(prefix + key) as { value?: unknown } | null)
        ?.value,
    set: (key, value) => source.saveLocalStorage(prefix + key, { value }),
  };
}
