import { Effect } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { HttpApiClient } from "effect/http-api";

export const WEB_API_ORIGIN = "https://api.zotero.org";

export const localOrigin = (port: number) => `http://127.0.0.1:${port}`;

export const makeClient = <
  ApiId extends string,
  Groups extends HttpApiGroup.Constraint,
>(
  api: HttpApi.HttpApi<ApiId, Groups>,
  options: {
    readonly baseUrl: string;
    readonly transformClient?: (
      client: HttpClient.HttpClient,
    ) => HttpClient.HttpClient;
  },
) =>
  HttpApiClient.make(api, {
    baseUrl: options.baseUrl,
    transformClient: (client) =>
      HttpClient.transformResponse(
        HttpClient.mapRequest(
          options.transformClient?.(client) ?? client,
          HttpClientRequest.setHeader("Zotero-API-Version", "3"),
        ),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      ),
  });
