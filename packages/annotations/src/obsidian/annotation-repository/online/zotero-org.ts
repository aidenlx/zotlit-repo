import type { Stream } from "effect";
import { Effect } from "effect";
import { HttpClient } from "effect/http";

import type { OnlineLibrary } from "./edit-access.ts";
import type { SendTarget } from "./send-target.ts";
import { acceptedText } from "./units.ts";
import { makeZoteroRequests } from "./zotero-requests.ts";

export const zoteroOrg = (
  { access, accessAnswers, checkAccess, webApi }: OnlineLibrary,
  wakes: Stream.Stream<unknown>,
): SendTarget => ({
  connection: Effect.gen(function* () {
    const now = yield* access;
    const key = yield* webApi;
    if (now.kind !== "known" || !key) return null;
    const { userID } = now.access;
    const http = yield* HttpClient.HttpClient;
    return {
      target: userID,
      requests: makeZoteroRequests({ userID, webApi: key }, http),
    };
  }),
  answers: accessAnswers,
  check: checkAccess,
  wakes,
  acceptedText,
  waitBeforeReadMs: 0,
  restoreNeedsNewKey: false,
});
