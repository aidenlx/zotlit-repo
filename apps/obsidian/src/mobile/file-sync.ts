import { Effect } from "effect";
import { HttpClient } from "effect/http";

import { transportError } from "@zotlit/obsidian-kit/http-client.ts";
import { SILENCE_LIMIT_MS } from "@zotlit/obsidian-mobile/http-client-phone.ts";

import { fileSources } from "#obsidian/file-sync.ts";

/**
 * Zotero labels the address of a file as JSON, and it is not JSON:
 * `CapacitorHttp` on iOS then drops the body. `fetch` reads it, with no time
 * limit of its own on Android.
 */
const fileAddressClient = (fetchHttp: HttpClient.HttpClient) =>
  HttpClient.transform(fetchHttp, (answer, request) =>
    Effect.timeoutOrElse(answer, {
      duration: SILENCE_LIMIT_MS,
      orElse: () => Effect.fail(transportError(request, "no answer")),
    }),
  );

export const mobileFileSources = fileSources({
  fileAddressClient,
  probeStreaming: false,
});
