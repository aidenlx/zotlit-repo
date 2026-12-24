import {
  Context,
  Effect,
  Layer,
  ScopedRef,
  Stream,
  SubscriptionRef,
} from "effect";

import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { accessToken } from "./credentials.ts";

import { pdfReadHandler } from "#desktop/pdf-read/cli.ts";
import { mcpUrl } from "#obsidian/item-query/mcp-settings.ts";
import { QueryService } from "#obsidian/item-query/service.ts";

export type LocalMcpState =
  | { readonly kind: "off" }
  | { readonly kind: "serving"; readonly url: string }
  | { readonly kind: "port-unavailable"; readonly port: number };

export class LocalMcp extends Context.Service<
  LocalMcp,
  {
    readonly state: Effect.Effect<LocalMcpState>;
    readonly changes: Stream.Stream<LocalMcpState>;
  }
>()("zotlit/local-mcp/LocalMcp") {}

export const layerLocalMcp = Layer.effect(
  LocalMcp,
  Effect.gen(function* () {
    const settings = yield* PluginSettings;
    const { app } = yield* PluginHost;
    const queries = yield* QueryService;
    const readPdf = yield* pdfReadHandler;
    const notifier = yield* Notifier;
    const listener = yield* ScopedRef.make((): unknown => undefined);
    const state = yield* SubscriptionRef.make<LocalMcpState>({ kind: "off" });

    yield* settings.changes.pipe(
      Stream.map((current) => ({
        enabled: current["mcp.enabled"],
        port: current["mcp.port"],
      })),
      Stream.changesWith(
        (a, b) => a.enabled === b.enabled && a.port === b.port,
      ),
      Stream.runForEach(
        Effect.fn("LocalMcp.configure")(function* ({ enabled, port }) {
          yield* ScopedRef.set(listener, Effect.void);
          yield* SubscriptionRef.set(state, { kind: "off" });
          if (!enabled) return;
          const { localServer } = yield* Effect.promise(
            () => import("./server.ts"),
          );
          const next = yield* ScopedRef.set(
            listener,
            Layer.build(
              localServer({
                port,
                token: () => accessToken(app.secretStorage),
                runs: { ...queries, readPdf },
              }),
            ),
          ).pipe(
            Effect.as<LocalMcpState>({ kind: "serving", url: mcpUrl(port) }),
            Effect.catch((error) =>
              Effect.logWarning(
                "The local MCP server did not start",
                error,
              ).pipe(
                Effect.andThen(
                  notifier.show(m.settings_mcp_failed({ port: String(port) })),
                ),
                Effect.as<LocalMcpState>({ kind: "port-unavailable", port }),
              ),
            ),
          );
          yield* SubscriptionRef.set(state, next);
        }),
      ),
      Effect.forkScoped,
    );

    return LocalMcp.of({
      state: SubscriptionRef.get(state),
      changes: SubscriptionRef.changes(state),
    });
  }),
);
