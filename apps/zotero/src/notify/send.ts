import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient, HttpApiMiddleware } from "effect/http-api";

import { layerClientVersionClient } from "@zotlit/cloud-contract";
import { ObsidianApi, ObsidianAuth } from "@zotlit/protocol";
import type { NotifyEvent } from "@zotlit/protocol";

import { notifyEnabled, notifyUrl } from "./shared.ts";
import { sourceReader } from "./source.ts";

import { getLogger } from "#kit/log.ts";
import { ZoteroPrefs } from "#kit/prefs.ts";
import { CompanionPrefs } from "#prefs/index.ts";

const logger = getLogger(["zotlit", "zotero", "notify", "send"]);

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

export const layerNotifySender = (version: string) =>
  Layer.effect(
    NotifySender,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const prefs = yield* CompanionPrefs;
      const zoteroPrefs = yield* ZoteroPrefs;
      const readSource = yield* sourceReader;
      const token = yield* zoteroPrefs.companionToken;

      const transport = HttpClient.mapRequestEffect(
        http,
        Effect.fnUntraced(function* (request) {
          const base = notifyUrl(prefs);
          if (!base)
            return yield* NotifyPreparationError.make({
              cause: new Error("no notify URL"),
            });
          const origin = yield* Effect.try({
            try: () => new URL("/", base).origin,
            catch: (cause) => NotifyPreparationError.make({ cause }),
          });
          return request.pipe(
            HttpClientRequest.prependUrl(origin),
            HttpClientRequest.bearerToken(Redacted.value(token)),
          );
        }),
      );
      const client = yield* HttpApiClient.makeWith(ObsidianApi, {
        httpClient: transport,
      }).pipe(
        Effect.provide([
          HttpApiMiddleware.layerClient(ObsidianAuth, ({ next, request }) =>
            next(request),
          ),
          layerClientVersionClient(version),
        ]),
      );

      const post = Effect.fnUntraced(function* (
        event: NotifyEventInput,
        base: string,
      ) {
        logger.info("dispatching notify event", { event: event.event, base });
        const source = yield* Effect.try({
          try: () => readSource(),
          catch: (cause) => NotifyPreparationError.make({ cause }),
        });
        const body = {
          ...event,
          profilePath: source.profileDir,
          dataPath: source.dataDir,
        } satisfies NotifyEvent;
        yield* client.notify
          .send({ payload: body })
          .pipe(Effect.timeout(SEND_TIMEOUT));
        logger.debug("notified listener", { event: event.event, base });
      });

      return {
        send: Effect.fnUntraced(function* (event: NotifyEventInput) {
          if (!notifyEnabled(prefs)) return;
          const base = notifyUrl(prefs);
          if (!base) return;
          yield* post(event, base).pipe(
            Effect.catch((error) =>
              Effect.sync(() =>
                logger.warn("failed to notify listener", {
                  event: event.event,
                  base,
                  error:
                    error._tag === "NotifyPreparationError"
                      ? error.cause
                      : error,
                }),
              ),
            ),
          );
        }),
      };
    }),
  );
