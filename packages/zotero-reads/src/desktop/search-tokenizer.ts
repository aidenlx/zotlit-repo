import { extname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

const ENTRY_POINT = "sqlite3_zotlit_init";

export function loadSearchTokenizer(
  sqlite: DatabaseSync,
  library: string,
): void {
  const load: (path: string, entryPoint: string) => void =
    sqlite.loadExtension.bind(sqlite);
  try {
    load(
      library.slice(0, library.length - extname(library).length),
      ENTRY_POINT,
    );
  } catch (cause) {
    const reason = Error.isError(cause) ? cause.message.trim() : String(cause);
    throw new Error(
      reason.includes(library) ? reason : `${library}: ${reason}`,
      { cause },
    );
  }
  sqlite.enableLoadExtension(false);
}
