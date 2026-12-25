import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import { Effect, Layer } from "effect";
import * as http from "node:http";
import * as https from "node:https";

import { layerZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";
import type { ZoteroHttp } from "@zotlit/plugin-kernel/zotero-http.ts";

const AGENT_OPTIONS = { keepAlive: true };

const layerAgent = Layer.effect(
  NodeHttpClient.HttpAgent,
  Effect.gen(function* () {
    // The bundle loads a Node builtin at its first use, so an agent made at the first request keeps node:http out of the start.
    let plain: http.Agent | undefined;
    let secure: https.Agent | undefined;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        plain?.destroy();
        secure?.destroy();
      }),
    );
    return {
      get http() {
        return (plain ??= new http.Agent(AGENT_OPTIONS));
      },
      get https() {
        return (secure ??= new https.Agent(AGENT_OPTIONS));
      },
    };
  }),
);

/**
 * Zotero can close a connection that it identifies as browser traffic, so this
 * client uses Node's transport: no browser origin or user agent, and no proxy
 * from the environment. Give each request body a known byte length, because
 * Zotero rejects chunked framing.
 */
export const layerZoteroHttpNode: Layer.Layer<ZoteroHttp> =
  layerZoteroHttp.pipe(
    Layer.provide(NodeHttpClient.layerNodeHttpNoAgent),
    Layer.provide(layerAgent),
  );
