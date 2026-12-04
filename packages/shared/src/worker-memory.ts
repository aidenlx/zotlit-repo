const MIB = 1024 ** 2;
const GIB = 1024 * MIB;
const floorBytes = 32 * MIB;

export const onlineReadLimits = {
  requestBytes: floorBytes / 4,
  hydrationBytes: floorBytes / 4,
  hydrationKeys: floorBytes / (256 * 1024),
  unaryReplyBytes: floorBytes / 8,
  streamRowBytes: floorBytes / 16,
  completeViewBytes: floorBytes / 4,
  sortRecordChars: floorBytes / 32,
  versionEntryChars: floorBytes / 512,
} as const;

export function workerMemoryBudgetBytes(hostBytes?: number): number {
  const navigator = (globalThis as { navigator?: { deviceMemory?: number } })
    .navigator;
  const bytes = hostBytes ?? (navigator?.deviceMemory ?? 0) * GIB;
  const mib = Number.isFinite(bytes) ? Math.floor(bytes / (128 * MIB)) : 0;
  return Math.max(floorBytes, Math.min(128, mib) * MIB);
}

export function payloadMemoryBytes(value: unknown, limit: number): number {
  if (typeof value === "string") return 32 + value.length * 4;
  if (!value || typeof value !== "object") return 16;
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer)
    return 64 + value.byteLength;
  let size = 64;
  const add = (entry: unknown) => {
    size += 16 + payloadMemoryBytes(entry, limit - size);
  };
  if (Array.isArray(value)) {
    for (const entry of value) {
      add(entry);
      if (size > limit) break;
    }
  } else if (value instanceof Map) {
    for (const [key, entry] of value) {
      add(key);
      add(entry);
      if (size > limit) break;
    }
  } else {
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      add(key);
      add((value as Record<string, unknown>)[key]);
      if (size > limit) break;
    }
  }
  return size;
}
