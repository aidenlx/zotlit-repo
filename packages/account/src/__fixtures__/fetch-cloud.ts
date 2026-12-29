import { Layer } from "effect";
import { FetchHttpClient } from "effect/http";

import { layerCloudHttpClient } from "@zotlit/device-grant/transport.ts";

import { SCRIPTED_CLOUD } from "./scripted-cloud.ts";

export interface FetchedRequest {
  readonly url: string;
  readonly init: RequestInit;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

type Answer = (request: FetchedRequest) => Response | Promise<Response>;

export const transportOver = (fetch: typeof globalThis.fetch) =>
  Layer.provide(layerCloudHttpClient, Layer.succeed(FetchHttpClient.Fetch, fetch));

export function fetchCloud() {
  const requests: FetchedRequest[] = [];
  const unanswered: Answer = () => Promise.reject(new TypeError("Failed to fetch"));
  const discovered: Answer = () =>
    Response.json({ issuer: SCRIPTED_CLOUD.issuer });
  const script = {
    discovery: discovered,
    token: unanswered,
    me: unanswered,
    revoke: unanswered,
  };
  const fetch: typeof globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : String(input);
    const { body } = init;
    const request = {
      url,
      init,
      headers: Object.fromEntries(new Headers(init.headers)),
      body:
        typeof body === "string"
          ? body
          : body instanceof Uint8Array
            ? new TextDecoder().decode(body)
            : "",
    };
    requests.push(request);
    const { pathname } = new URL(url);
    return (pathname.endsWith("/.well-known/openid-configuration")
      ? script.discovery
      : pathname.endsWith("/oauth2/token")
      ? script.token
      : pathname.endsWith("/oauth2/revoke")
        ? script.revoke
        : script.me)(request);
  };
  return { requests, script, layer: transportOver(fetch) };
}
