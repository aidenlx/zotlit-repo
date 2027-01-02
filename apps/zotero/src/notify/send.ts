import { Context, Effect, Layer } from "effect";

import type { NotifyEvent } from "@zotlit/protocol";

import { notifyEnabled, notifyUrl } from "./shared.ts";
import { sourceReader } from "./source.ts";

import { getLogger } from "#kit/log.ts";
import {
  makeObsidianApiClient,
  ObsidianApiPreparationError,
} from "#kit/obsidian-api-client.ts";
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

export class NotifySender extends Context.Service<
  NotifySender,
  { readonly send: (event: NotifyEventInput) => Effect.Effect<void> }
>()("zotlit/zotero/NotifySender") {}

export const layerNotifySender = (version: string) =>
  Layer.effect(
    NotifySender,
    Effect.gen(function* () {
      const prefs = yield* CompanionPrefs;
      const readSource = yield* sourceReader;
      const client = yield* makeObsidianApiClient(version);

      const post = Effect.fnUntraced(function* (
        event: NotifyEventInput,
        base: string,
      ) {
        logger.info("dispatching notify event", { event: event.event, base });
        const source = yield* Effect.try({
          try: () => readSource(),
          catch: (cause) => ObsidianApiPreparationError.make({ cause }),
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
                    error._tag === "ObsidianApiPreparationError"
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
