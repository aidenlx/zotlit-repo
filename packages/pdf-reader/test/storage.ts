import type { ReaderHost } from "#/core/index.ts";

import { MemoryDeviceStorage } from "@zotlit/obsidian-kit/__fixtures__/obsidian-device-storage.ts";

import { hostStorage } from "#/obsidian/storage.ts";

export const testStorage = (): ReaderHost["storage"] =>
  hostStorage(new MemoryDeviceStorage(), "test:");
