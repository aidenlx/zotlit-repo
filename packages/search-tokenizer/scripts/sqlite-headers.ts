import { copyPinnedFiles } from "@zotlit/config/pinned-file";

import toolchain from "#toolchain" with { type: "json" };

export const copySqliteHeaders = (folder: string): Promise<void> =>
  copyPinnedFiles(toolchain.sqlite.headers, folder);
