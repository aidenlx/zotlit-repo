import type { HttpClientRequest } from "effect/http";

const NULL_BODY_STATUS: ReadonlySet<number> = new Set([
  101, 103, 204, 205, 304,
]);

export function webResponse(
  status: number,
  headers: Readonly<Record<string, string>>,
  body: ArrayBuffer,
): Response {
  return new Response(NULL_BODY_STATUS.has(status) ? null : body, {
    status,
    headers,
  });
}

export function sentHeaders(
  request: HttpClientRequest.HttpClientRequest,
): Record<string, string> {
  const { "content-length": _length, ...headers } = request.headers;
  return headers;
}
