import { Effect, Layer, Option, Stream } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { UnsentSender } from "./sender.ts";
import { UnsentAnnotations } from "./unsent-annotations.ts";

export const layerUnsentLibrary = ({
  access,
  accessChanges,
}: Pick<OnlineLibrary, "access" | "accessChanges">): Layer.Layer<
  UnsentLibrary,
  never,
  UnsentAnnotations | UnsentSender
> =>
  Layer.effect(
    UnsentLibrary,
    Effect.gen(function* () {
      const unsent = yield* UnsentAnnotations;
      const { condition } = yield* UnsentSender;

      const present = Effect.gen(function* () {
        const now = yield* access;
        const userID = now.kind === "known" ? now.access.userID : null;
        const summary = yield* unsent.summary(userID);
        const ownerUnknown = userID === null && summary.otherAccounts > 0;
        return ownerUnknown ? null : { userID, summary };
      }).pipe(Effect.orElseSucceed(() => null));

      const summaries = Stream.mergeAll(
        [
          Stream.make(undefined),
          Stream.map(unsent.changes, () => undefined),
          Stream.map(accessChanges, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.mapEffect(() => present),
        Stream.map((now) => now && now.summary),
      );

      return UnsentLibrary.of(
        Option.some({
          changes: Stream.zipLatestWith(
            summaries,
            condition,
            (summary, sending) => ({ summary, condition: sending }),
          ),
          left: Effect.map(present, (now) => {
            if (!now) return null;
            const { userID, summary } = now;
            return {
              count: summary.waiting + summary.refused + summary.questions,
              remove: userID === null ? Effect.void : unsent.removeAll(userID),
            };
          }),
        }),
      );
    }).pipe(withLogCategory("annotation-repository")),
  );
