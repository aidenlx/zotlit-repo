import { Schema } from "effect";
import {
  HttpApi,
  HttpApiEndpoint,
  HttpApiError,
  HttpApiGroup,
  HttpApiMiddleware,
  HttpApiSecurity,
} from "effect/http-api";

import {
  ClientVersion,
  PROBLEM_TYPE_BASE,
  RequestProblems,
  Unauthorized,
} from "@zotlit/cloud-contract";

import { noteStatusResponseSchema } from "./note-status.ts";
import type { NotifyEvent } from "./notify.ts";
import { notifyEventSchema } from "./notify.ts";
import { batchUpdateRequestSchema, importNotesRequestSchema } from "./url.ts";

export const OBSIDIAN_API_PREFIX = "/zotlit/v1";

export type ObsidianNotifyEvent = NotifyEvent;

export class OnlineLibrarySource extends HttpApiError.Problem<OnlineLibrarySource>()(
  "OnlineLibrarySource",
  {
    type: `${PROBLEM_TYPE_BASE}online_library`,
    status: 409,
    title:
      "ZotLit on this computer uses the online library, not the local Zotero library.",
  },
  {
    code: Schema.tag("online_library"),
    request_id: Schema.optionalKey(Schema.String),
  },
) {}

export class ObsidianAuth extends HttpApiMiddleware.Service<ObsidianAuth>()(
  "zotlit/obsidian/ObsidianAuth",
  {
    requiredForClient: true,
    security: { bearer: HttpApiSecurity.bearer },
    error: [Unauthorized],
  },
) {}

const notifyGroup = HttpApiGroup.make("notify")
  .add(
    HttpApiEndpoint.post("send", "/notify", {
      payload: notifyEventSchema,
    }),
  )
  .middleware(ObsidianAuth);

const literatureNotesGroup = HttpApiGroup.make("literatureNotes")
  .add(
    HttpApiEndpoint.put("update", "/literature-notes", {
      payload: batchUpdateRequestSchema,
      error: OnlineLibrarySource,
    }),
    HttpApiEndpoint.get("status", "/literature-notes", {
      success: noteStatusResponseSchema,
      error: HttpApiError.NotFound,
    }),
  )
  .middleware(ObsidianAuth);

const zoteroNotesGroup = HttpApiGroup.make("zoteroNotes")
  .add(
    HttpApiEndpoint.put("import", "/zotero-notes", {
      payload: importNotesRequestSchema,
      error: OnlineLibrarySource,
    }),
  )
  .middleware(ObsidianAuth);

export const ObsidianApi = HttpApi.make("ZotlitObsidian")
  .add(notifyGroup)
  .add(literatureNotesGroup)
  .add(zoteroNotesGroup)
  .prefix(OBSIDIAN_API_PREFIX)
  .middleware(ClientVersion)
  .middleware(RequestProblems);
