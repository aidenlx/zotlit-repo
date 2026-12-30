// The request URL checks are adapted from honojs/node-server `src/url.ts` (@hono/node-server 2.0.10).
// Original implementation © 2022 - present, Yusuke Wada and Hono contributors, MIT License. See NOTICE.

import type { Handler } from "#obsidian/local-server/http-router.ts";
import type { HttpServerRequest } from "#obsidian/local-server/http-server-request.ts";
import { Cause, Console, Effect, FiberSet, Result } from "effect";
import * as Headers from "effect/http/Headers";
import { Buffer } from "node:buffer";
import type {
  IncomingMessage,
  RequestListener,
  ServerResponse,
} from "node:http";
import { text } from "node:stream/consumers";

import { drainAfterResponse } from "./drain-request.ts";

import { RequestError } from "#obsidian/local-server/http-server-request.ts";
import * as Response from "#obsidian/local-server/http-server-response.ts";

const SIMPLE_HOST = /^[a-z0-9._-]+(?::(?:[1-5]\d{3,4}|[6-9]\d{3}))?$/;
const SIMPLE_PATH = /^\/[!#$&-;=?-[\]_a-z~]*$/;
const DOT_SEGMENT = /\/\.\.?(?:[/?#]|$)/;

function requestUrl(
  incoming: IncomingMessage,
  hostname: string,
): string | undefined {
  const target = incoming.url ?? "";
  let url: URL;
  if (target.startsWith("http://") || target.startsWith("https://")) {
    const parsed = URL.parse(target);
    if (!parsed) return undefined;
    url = parsed;
  } else {
    const host = incoming.headers.host || hostname;
    if (!host) return undefined;
    const simpleHost = SIMPLE_HOST.test(host);
    if (simpleHost) {
      if (!target) return "/";
      if (!target.startsWith("/")) return undefined;
      if (SIMPLE_PATH.test(target) && !DOT_SEGMENT.test(target)) return target;
    }
    const parsed = URL.parse(`http://${host}${target}`);
    if (
      !parsed ||
      (!simpleHost &&
        parsed.hostname.length !== host.length &&
        // oxlint-disable-next-line zotlit-search/no-lowercase-match -- a host name of an HTTP request
        parsed.hostname !== host.replace(/:\d+$/, "").toLowerCase())
    )
      return undefined;
    url = parsed;
  }
  return url.pathname + url.search;
}

function toRequest(
  incoming: IncomingMessage,
  hostname: string,
): HttpServerRequest | undefined {
  const url = requestUrl(incoming, hostname);
  if (url === undefined) return undefined;
  const headers: [string, string][] = [];
  for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
    headers.push([
      incoming.rawHeaders[index]!,
      incoming.rawHeaders[index + 1]!,
    ]);
  }
  return {
    method: incoming.method ?? "GET",
    url,
    headers: Headers.fromInput(headers),
    text: Effect.tryPromise({
      try: () => text(incoming),
      catch: (cause) => RequestError.make({ cause }),
    }),
  };
}

function write(
  outgoing: ServerResponse,
  response: Response.HttpServerResponse,
  head: boolean,
): void {
  if (head || response.body === undefined) {
    outgoing.writeHead(response.status, response.headers);
    outgoing.end();
  } else {
    outgoing.writeHead(response.status, {
      ...response.headers,
      "content-length": Buffer.byteLength(response.body),
    });
    outgoing.end(response.body);
  }
}

export const makeHandler = Effect.fnUntraced(function* (
  app: Handler<never>,
  options: { readonly hostname: () => string },
) {
  const run = yield* FiberSet.makeRuntime();
  const listener: RequestListener = (incoming, outgoing) => {
    const request = toRequest(incoming, options.hostname());
    if (!request) {
      write(outgoing, Response.empty({ status: 400 }), false);
      return;
    }
    drainAfterResponse(incoming, outgoing);
    run(
      Effect.suspend(() => app(request)).pipe(
        Effect.catchCause((cause) => {
          const defect = Cause.findDefect(cause);
          if (Result.isSuccess(defect) && defect.success instanceof Error) {
            return Effect.as(
              Console.error(defect.success),
              Response.text("Internal Server Error", { status: 500 }),
            );
          }
          return Effect.succeed(Response.empty({ status: 500 }));
        }),
        Effect.tap((response) =>
          Effect.sync(() =>
            write(outgoing, response, request.method === "HEAD"),
          ),
        ),
      ),
    );
  };
  return listener;
});
