import { Effect, Layer, Option, Stream } from "effect";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { UnsentLibrary } from "@zotlit/plugin-services/obsidian/library-source/unsent-library.ts";

import type { OnlineLibrary } from "./edit-access.ts";
import { groupOf, UnsentSender } from "./sender.ts";
import { UnsentAnnotations } from "./unsent-annotations.ts";

import { nextStep } from "#core/unsent-annotation/model.ts";
import {
  asksOnline,
  onlineCapabilityOf,
} from "#obsidian/annotation-repository/capability.ts";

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
        const all = yield* unsent.summary(userID);
        const ownerUnknown = userID === null && all.otherAccounts > 0;
        if (ownerUnknown) return null;
        const notAllowed = (yield* unsent.records).filter(
          (record) =>
            record.userID === userID &&
            nextStep(record) !== null &&
            asksOnline(onlineCapabilityOf(now, groupOf(record))),
        ).length;
        const waiting = all.waiting - notAllowed;
        return { userID, summary: { ...all, waiting, notAllowed } };
      }).pipe(Effect.orElseSucceed(() => null));

      const summaries = Stream.mergeAll(
        [
          Stream.make(undefined),
          Stream.map(unsent.changes, () => undefined),
          Stream.map(accessChanges, () => undefined),
        ],
        { concurrency: "unbounded" },
      ).pipe(Stream.mapEffect(() => present));

      return UnsentLibrary.of(
        Option.some({
          changes: Stream.zipLatestWith(
            summaries,
            condition,
            (now, sending) => ({
              summary: now && now.summary,
              condition: sending,
            }),
          ),
          left: Effect.map(present, (now) => {
            if (!now) return null;
            const { userID, summary } = now;
            return {
              count:
                summary.waiting +
                summary.notAllowed +
                summary.refused +
                summary.questions,
              remove: userID === null ? Effect.void : unsent.removeAll(userID),
            };
          }),
        }),
      );
    }).pipe(withLogCategory("annotation-repository")),
  );
