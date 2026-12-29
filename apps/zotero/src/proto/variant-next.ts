// PROTOTYPE. The pane of next as it is: addon/prefs.xhtml, no attach.
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import { Effect } from "effect";

export const prepare = (_rootURI: string) => Effect.void;
export const attach = (_pane: PrefsPane) => Effect.void;
