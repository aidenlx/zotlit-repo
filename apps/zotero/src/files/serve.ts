import type { ServerRequest } from "#kit/server.ts";
import { Effect, Option, Schema } from "effect";

import {
  acceptedSourceIds,
  checkProtocolVersion,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
  SOURCE_MISMATCH_STATUS,
} from "@zotlit/protocol";
import { cannotFail } from "@zotlit/shared/cannot-fail";

import { ZoteroEnv } from "#kit/env.ts";
import { ZoteroFiles } from "#kit/files.ts";
import { ZoteroServer } from "#kit/server.ts";

export const serveObsidian = Effect.fnUntraced(function* <
  Request,
  Response,
  ResponseJson,
>(
  path: string,
  endpoint: {
    readonly request: Schema.Decoder<Request>;
    readonly response: Schema.Codec<Response, ResponseJson>;
    readonly answer: (request: Request) => Effect.Effect<Response>;
  },
) {
  const server = yield* ZoteroServer;
  const { uri } = yield* ZoteroFiles;
  const { profileDir, dataDir } = yield* ZoteroEnv;
  const sourceIds = acceptedSourceIds(profileDir, dataDir, uri);
  const decode = Schema.decodeUnknownOption(endpoint.request);
  const encode = Schema.encodeEffect(Schema.fromJsonString(endpoint.response));

  yield* server.post(
    path,
    Effect.fnUntraced(function* ({ headers, data }: ServerRequest) {
      if (!checkProtocolVersion(headers[PROTOCOL_VERSION_HEADER]).ok)
        return { status: 426 };
      if (!sourceIds.includes(headers[SOURCE_ID_HEADER] ?? ""))
        return { status: SOURCE_MISMATCH_STATUS };
      const request = decode(data);
      if (Option.isNone(request)) return { status: 400 };
      const answer = yield* endpoint.answer(request.value);
      const json = yield* encode(answer).pipe(
        cannotFail("the Companion makes the answer"),
      );
      return { status: 200, json };
    }),
  );
});
