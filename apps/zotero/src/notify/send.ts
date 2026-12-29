import { Context, Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
  PROTOCOL_VERSION,
  PROTOCOL_VERSION_HEADER,
  SOURCE_ID_HEADER,
} from "@zotlit/protocol";
import type { NotifyEvent } from "@zotlit/protocol";
import { encodeJson } from "@zotlit/shared/json";

import { notifyEnabled, notifyUrl } from "./shared.ts";
import { sourceDebugDirs, sourceId } from "./source.ts";

import { logger as appLogger } from "#lib/logger.ts";

const logger = appLogger.getChild(["notify", "send"]);

const SEND_TIMEOUT = "10 seconds";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

export type NotifyEventInput = DistributiveOmit<
  NotifyEvent,
  "profilePath" | "dataPath"
>;

class NotifyPreparationError extends Schema.TaggedError<
  NotifyPreparationError,
  { readonly brand: unique symbol }
>()("NotifyPreparationError", { cause: Schema.Defect() }) {}

export class NotifySender extends Context.Service<
  NotifySender,
  { readonly send: (event: NotifyEventInput) => Effect.Effect<void> }
>()("zotlit/zotero/NotifySender") {}

export const layerNotifySender = Layer.effect(
  NotifySender,
  Effect.map(Effect.service(HttpClient.HttpClient), (client) => ({
    send: (event: NotifyEventInput) => {
      if (!notifyEnabled()) return Effect.void;
      const base = notifyUrl();
      if (!base) return Effect.void;
      return Effect.gen(function* () {
        logger.info("dispatching notify event", { event: event.event, base });
        const { dirs, url, source } = yield* Effect.try({
          try: () => ({
            dirs: sourceDebugDirs(),
            url: new URL("/notify", base),
            source: sourceId(),
          }),
          catch: (cause) => NotifyPreparationError.make({ cause }),
        });
        const body = yield* encodeJson({
          ...event,
          ...dirs,
        } satisfies NotifyEvent);
        yield* client
          .execute(
            HttpClientRequest.post(url).pipe(
              HttpClientRequest.setHeaders({
                [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
                [SOURCE_ID_HEADER]: source,
              }),
              HttpClientRequest.bodyText(body, "application/json"),
            ),
          )
          .pipe(Effect.timeout(SEND_TIMEOUT));
        logger.debug("notified listener", { event: event.event, base });
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() =>
            logger.warn("failed to notify listener", {
              event: event.event,
              base,
              error:
                error._tag === "NotifyPreparationError" ? error.cause : error,
            }),
          ),
        ),
      );
    },
  })),
);
