import type { Effect as EffectType } from "effect";
import { Effect } from "effect";

import { loadingNotice } from "@zotlit/obsidian-kit/notice.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

export const withLoadingNotice = Effect.fn("QueryView.withLoadingNotice")(
  function* <A, E, R>(read: EffectType.Effect<A, E, R>) {
    const notice = yield* (yield* Notifier).progress;
    yield* Effect.forkScoped(
      Effect.delay(
        notice.setMessage(loadingNotice(m.query_view_loading())),
        "200 millis",
      ),
    );
    return yield* read;
  },
  Effect.scoped,
);
