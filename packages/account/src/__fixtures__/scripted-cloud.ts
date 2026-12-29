import { Effect, Schema } from "effect";
import type { HttpClientRequest } from "effect/http";
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/http";

import { cannotFail } from "@zotlit/shared/cannot-fail";

import type { CloudConfig } from "@zotlit/device-grant/cloud.ts";

export const SCRIPTED_CLOUD: CloudConfig = {
  accountOrigin: "https://account.test",
  apiOrigin: "https://api.test",
  apiAudience: "https://api.test/",
  issuer: "https://account.test/api/auth",
};

export interface ScriptedRequest {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface ScriptedAnswer {
  readonly status: number;
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export type Scripted = Effect.Effect<ScriptedAnswer, "transport">;

export const answers = {
  json: (status: number, value: unknown): Scripted =>
    Effect.succeed({ status, body: JSON.stringify(value) }),
  text: (status: number, body: string): Scripted =>
    Effect.succeed({ status, body }),
  transport: Effect.fail("transport" as const) satisfies Scripted,
  problem: <A extends { readonly status: number }>(
    schema: Schema.Codec<A, unknown>,
    value: A,
    headers: Readonly<Record<string, string>> = {},
  ): Scripted =>
    Effect.map(Schema.encodeEffect(schema)(value).pipe(
        cannotFail("A problem of the contract encodes to JSON"),
      ), (body) => ({
      status: value.status,
      body: JSON.stringify(body),
      headers: { "content-type": "application/problem+json", ...headers },
    })),
};

function bodyText(request: HttpClientRequest.HttpClientRequest): string {
  const { body } = request;
  if (body._tag === "Uint8Array") return new TextDecoder().decode(body.body);
  if (body._tag === "Raw" && typeof body.body === "string") return body.body;
  return "";
}

export function scriptedCloud() {
  const requests: ScriptedRequest[] = [];
  const script = {
    discovery: answers.json(200, { issuer: SCRIPTED_CLOUD.issuer }),
    token: answers.transport as Scripted,
    me: answers.transport as Scripted,
    revoke: answers.transport as Scripted,
    device: answers.transport as Scripted,
  };
  const client = HttpClient.make((request, url) => {
    requests.push({
      method: request.method,
      url: url.href,
      headers: { ...request.headers },
      body: bodyText(request),
    });
    const answer = url.pathname.endsWith("/.well-known/openid-configuration")
      ? script.discovery
      : url.pathname.endsWith("/oauth2/token")
      ? script.token
      : url.pathname.endsWith("/oauth2/revoke")
        ? script.revoke
        : url.pathname.endsWith("/device/code")
          ? script.device
          : script.me;
    return Effect.mapBoth(answer, {
      onSuccess: ({ status, body, headers }) =>
        HttpClientResponse.fromWeb(
          request,
          new Response(body, {
            status,
            headers: { "content-type": "application/json", ...headers },
          }),
        ),
      onFailure: () =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request }),
        }),
    });
  });
  const sentTo = (path: string) =>
    requests.filter(({ url }) => new URL(url).pathname.endsWith(path));
  return {
    client,
    script,
    requests,
    tokenRequests: () => sentTo("/oauth2/token"),
    revokeRequests: () => sentTo("/oauth2/revoke"),
    apiRequests: () =>
      requests.filter(({ url }) => url.startsWith(SCRIPTED_CLOUD.apiOrigin)),
  };
}
