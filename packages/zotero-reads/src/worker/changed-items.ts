import type { ChangeEvent } from "#contract/rpc.ts";
import { Effect, Stream } from "effect";

import { changedItemsSince } from "@zotlit/db";
import type { ItemChangeMark } from "@zotlit/db";
import { withLogCategory } from "@zotlit/plugin-kernel/worker/effect-log-category.ts";
import { failureFacts } from "@zotlit/shared/log-text";
import { formatIndexedKey } from "@zotlit/zotero-types/keys";

import type { Connection } from "./connection.ts";
import { read } from "./connection.ts";

const CHANGED_ITEMS_LIMIT = 1000;

export const withChangedItems = (
  connection: Connection["Service"],
  changes: Stream.Stream<ChangeEvent>,
): Stream.Stream<ChangeEvent> =>
  Stream.suspend(() => {
    let held: { database: number; mark: ItemChangeMark } | null = null;
    return Stream.mapEffect(changes, (event) =>
      event._tag !== "changed"
        ? Effect.succeed(event)
        : Effect.scoped(
            Effect.flatMap(connection.borrow, (client) =>
              read(client, (current): ChangeEvent => {
                const database = connection.databaseGeneration(current);
                const { mark, items } = changedItemsSince(
                  current,
                  held?.database === database ? held.mark : null,
                  CHANGED_ITEMS_LIMIT,
                );
                held = { database, mark };
                return items
                  ? {
                      ...event,
                      items: [
                        ...new Set(
                          items.map(({ key, groupID }) =>
                            formatIndexedKey(key, groupID),
                          ),
                        ),
                      ],
                    }
                  : event;
              }),
            ),
          ).pipe(
            Effect.tapCause((cause) =>
              Effect.logDebug("The changed items could not be read").pipe(
                Effect.annotateLogs({ failure: failureFacts(cause) }),
                withLogCategory("zotero-reads"),
              ),
            ),
            Effect.orElseSucceed(() => event),
            Effect.catchDefect(() => Effect.succeed(event)),
          ),
    );
  });
