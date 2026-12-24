import type { ZoteroDatabase } from "#client/database.ts";

export function withCacheKiB(
  db: ZoteroDatabase,
  kib: number,
  write: () => void,
): void {
  const { cache_size } = db.get<{ cache_size: number }>("pragma cache_size")!;
  db.run(`pragma cache_size = -${kib}`);
  try {
    write();
  } finally {
    db.run(`pragma cache_size = ${cache_size}`);
  }
}
