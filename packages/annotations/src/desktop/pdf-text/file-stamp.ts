import type { Stats } from "node:fs";

import type { FileStamp } from "@zotlit/db/pdf-text";

export const stampOf = ({ size, mtimeMs }: Stats): FileStamp => ({
  size,
  modifiedMs: Math.trunc(mtimeMs),
});
