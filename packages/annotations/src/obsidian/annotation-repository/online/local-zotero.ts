import type {
  LocalAccess,
  SenderAnswer,
} from "#core/unsent-annotation/delivery.ts";
import { Effect, Equal, Ref, Stream } from "effect";

import type { ZoteroLocalApi } from "@zotlit/plugin-services/obsidian/zotero-local-api/service.ts";
import { connectLocal } from "@zotlit/plugin-services/obsidian/zotero-writes/local.ts";

import type { SendTarget } from "./send-target.ts";

import { LOCAL_WRITE_ARRIVES_WITHIN_MS } from "#core/unsent-annotation/delivery.ts";

export const localZotero = Effect.fnUntraced(function* (
  api: ZoteroLocalApi["Service"],
  wakes: Stream.Stream<unknown>,
): Effect.fn.Return<SendTarget> {
  const last = yield* Ref.make<SenderAnswer>({
    access: { kind: "unknown" },
    serial: 0,
    era: 0,
  });
  const forgetRefusedWrites = api.probe;
  const access = Effect.gen(function* (): Effect.fn.Return<LocalAccess | null> {
    const state = yield* api.state;
    if (state.kind !== "available") return null;
    return {
      kind: "local",
      serverID: state.source.serverID,
      authorized: state.authorized,
      readOnlyLibraries: [...(yield* api.readOnlyLibraries)],
    };
  });
  const answered = (now: LocalAccess | null) =>
    Ref.updateAndGet(last, ({ serial, era }): SenderAnswer => ({
      access: now ?? { kind: "unknown" },
      serial: serial + 1,
      era,
    }));

  return {
    connection: connectLocal(api),
    answers: Stream.mergeAll(
      [
        Stream.succeed(undefined),
        api.capabilityChanges,
        api.writeRefusalsRetired,
      ],
      { concurrency: "unbounded" },
    ).pipe(
      Stream.mapEffect(() => Effect.flatMap(access, (now) => answered(now))),
    ),
    check: Effect.gen(function* () {
      const now = yield* access;
      if (!now) return null;
      if (!Equal.equals(now, (yield* Ref.get(last)).access))
        return yield* answered(now);
      yield* forgetRefusedWrites;
      const again = yield* access;
      return again && (yield* answered(again));
    }),
    // A Zotero that restarted with other data tells nothing by itself.
    wakes: Stream.tap(wakes, () =>
      Effect.flatMap(api.demandSource, (open) =>
        open ? api.probe : Effect.void,
      ),
    ),
    arrivesWithinMs: LOCAL_WRITE_ARRIVES_WITHIN_MS,
    restoresUnderNewKey: true,
  };
});
