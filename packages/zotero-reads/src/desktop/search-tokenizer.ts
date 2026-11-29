import { extname } from "node:path";
import type { DatabaseSync } from "node:sqlite";

const ENTRY_POINT = "sqlite3_zotlit_init";

export function loadSearchTokenizer(
  sqlite: DatabaseSync,
  library: string,
): void {
  const load: (path: string, entryPoint: string) => void =
    sqlite.loadExtension.bind(sqlite);
  load(library.slice(0, library.length - extname(library).length), ENTRY_POINT);
  sqlite.enableLoadExtension(false);
}
