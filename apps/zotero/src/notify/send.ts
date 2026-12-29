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
import { sourceReader } from "./source.ts";

import { getLogger } from "#kit/log.ts";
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

export const layerNotifySender = Layer.effect(
  NotifySender,
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const prefs = yield* CompanionPrefs;
    const readSource = yield* sourceReader;

    const post = Effect.fnUntraced(function* (
      event: NotifyEventInput,
      base: string,
    ) {
      logger.info("dispatching notify event", { event: event.event, base });
      const { source, url } = yield* Effect.try({
        try: () => ({ source: readSource(), url: new URL("/notify", base) }),
        catch: (cause) => NotifyPreparationError.make({ cause }),
      });
      const body = yield* encodeJson({
        ...event,
        profilePath: source.profileDir,
        dataPath: source.dataDir,
      } satisfies NotifyEvent);
      yield* client
        .execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.setHeaders({
              [PROTOCOL_VERSION_HEADER]: String(PROTOCOL_VERSION),
              [SOURCE_ID_HEADER]: source.sourceId,
            }),
            HttpClientRequest.bodyText(body, "application/json"),
          ),
        )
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
                  error._tag === "NotifyPreparationError" ? error.cause : error,
              }),
            ),
          ),
        );
      }),
    };
  }),
);
