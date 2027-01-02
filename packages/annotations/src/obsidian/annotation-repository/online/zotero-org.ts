import type { Stream } from "effect";

import { connectOnline } from "@zotlit/plugin-services/obsidian/zotero-writes/online.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import type { SendTarget } from "./send-target.ts";

export const zoteroOrg = (
  library: OnlineLibrary,
  wakes: Stream.Stream<unknown>,
): SendTarget => ({
  connection: connectOnline(library),
  answers: library.accessAnswers,
  check: library.checkAccess,
  wakes,
  arrivesWithinMs: 0,
  restoresUnderNewKey: false,
});
