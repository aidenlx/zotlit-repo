import type { Effect } from "effect";
import { Schema } from "effect";

import type { HttpServerResponse } from "./http-server-response.ts";

export class RequestError extends Schema.TaggedError<
  RequestError,
  { readonly brand: unique symbol }
>()("RequestError", {
  cause: Schema.Defect(),
}) {}

export interface HttpServerRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly text: Effect.Effect<string, RequestError>;
}

export type Handler<E> = (
  request: HttpServerRequest,
) => Effect.Effect<HttpServerResponse, E>;

const tryDecode = (text: string): string => {
  try {
    return decodeURI(text);
  } catch {
    return text.replaceAll(/(?:%[0-9A-Fa-f]{2})+/g, (match) => {
      try {
        return decodeURI(match);
      } catch {
        return match;
      }
    });
  }
};

export function pathname(request: Pick<HttpServerRequest, "url">): string {
  const { url } = request;
  const end = url.search(/[?#]/);
  const path = end === -1 ? url : url.slice(0, end);
  if (!path.includes("%")) return path;
  return tryDecode(
    path.includes("%25") ? path.replaceAll("%25", "%2525") : path,
  );
}
