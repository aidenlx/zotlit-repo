import { Effect } from "effect";

import { sharedPorts } from "#obsidian/zotero-reads/library-source-web.ts";

export const mobileLibrarySourcePorts = sharedPorts(
  Effect.sync((): string | null => navigator.languages[0] ?? null),
);
