import { Effect } from "effect";

import { listInstalledStyles } from "@zotlit/citations/desktop/pandoc/installed-styles.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { ZoteroPref } from "@zotlit/plugin-services/core/zotero-pref/service.ts";

const logged = withLogCategory("note-feature");

export const installedStyles = Effect.gen(function* () {
  const { dataDir } = yield* (yield* ZoteroPref).current;
  if (!dataDir) return [];
  return yield* listInstalledStyles(dataDir).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.as(
        Effect.logWarning("Cannot read the installed CSL styles", error).pipe(
          logged,
        ),
        [],
      ),
    ),
  );
});
