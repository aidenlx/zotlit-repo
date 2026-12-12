export function dataSize(bytes: number): string {
  const [unit, size] =
    bytes >= 1e9
      ? (["gigabyte", bytes / 1e9] as const)
      : bytes >= 1e6
        ? (["megabyte", bytes / 1e6] as const)
        : (["kilobyte", bytes / 1e3] as const);
  return new Intl.NumberFormat(undefined, {
    style: "unit",
    unit,
    maximumFractionDigits: 1,
  }).format(size);
}

export type StorageRoom = "space" | "near" | "full";

export interface StorageUsageWords {
  readonly used: string;
  readonly limit: string;
  readonly left: string;
  readonly room: StorageRoom;
}

const NEAR_FULL_SHARE = 0.9;

export function storageUsageWords(
  usedBytes: number,
  quotaBytes: number,
): StorageUsageWords {
  return {
    used: dataSize(usedBytes),
    limit: dataSize(quotaBytes),
    left: dataSize(Math.max(quotaBytes - usedBytes, 0)),
    room:
      usedBytes >= quotaBytes
        ? "full"
        : usedBytes / quotaBytes >= NEAR_FULL_SHARE
          ? "near"
          : "space",
  };
}
