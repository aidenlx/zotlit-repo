import type { ZoteroEnv } from "#kit/env.ts";
import type { PrefsPane } from "#kit/prefs-pane-events.ts";
import type { PrefValue } from "#kit/prefs.ts";
import type { ProgressNotice } from "#kit/progress-notice.ts";
import type { PluginPrefKey } from "#types/prefs.ts";
import { Clock, Effect, FiberSet, Layer, Stream } from "effect";
import { render } from "preact";

import type { DatabaseActions } from "./database-section.tsx";
import { DatabaseSection } from "./database-section.tsx";
import { databaseView } from "./model.ts";

import "#prefs/ui/theme.css";
import type { ObsidianActions } from "./obsidian-section.tsx";
import { ObsidianSection } from "./obsidian-section.tsx";

import {
  layerPrefsPaneEvents,
  PrefsPaneEvents,
} from "#kit/prefs-pane-events.ts";
import { WalCheckpoint } from "#notify/freshness.ts";
import { CompanionPrefs } from "#prefs/index.ts";
import { preferredPaneType } from "#prefs/pane-type.ts";
import { showWriteOutcome } from "#status/write-now.ts";

const LIVE_UPDATES = "extensions.zotlit.notify" as const;
const ADDRESS = "extensions.zotlit.notify-url" as const;
const OPEN_IN = "extensions.zotlit.pane-type" as const;
const AUTOMATIC = "extensions.zotlit.wal-checkpoint";

function mountOf({ root }: PrefsPane, id: string): Element {
  const element = root.ownerDocument.getElementById(id);
  if (!element) throw new Error(`the ZotLit pane has no #${id}`);
  return element;
}

export const attachSettings = Effect.fnUntraced(function* (pane: PrefsPane) {
  const obsidian = mountOf(pane, "zotlit-pane-obsidian");
  const database = mountOf(pane, "zotlit-pane-database");
  const prefs = yield* CompanionPrefs;
  const checkpoint = yield* WalCheckpoint;
  const run = yield* FiberSet.makeRuntime<
    ProgressNotice | WalCheckpoint | ZoteroEnv
  >();
  const set = (key: PluginPrefKey) => (value: PrefValue) => {
    run(prefs.set(key, value));
  };

  const obsidianActions: ObsidianActions = {
    setLiveUpdates: set(LIVE_UPDATES),
    setAddress: set(ADDRESS),
    setOpenIn: set(OPEN_IN),
  };
  const drawObsidian = Effect.sync(() => {
    const address = prefs.read(ADDRESS);
    render(
      <ObsidianSection
        settings={{
          liveUpdates: prefs.read(LIVE_UPDATES) === true,
          address: typeof address === "string" ? address : "",
          openIn: preferredPaneType(prefs) ?? "active",
        }}
        actions={obsidianActions}
      />,
      obsidian,
    );
  });

  const databaseActions: DatabaseActions = {
    setAutomatic: set(AUTOMATIC),
    update: () => {
      run(showWriteOutcome(pane.window));
    },
  };
  const drawDatabase = Effect.fnUntraced(function* ({
    quiet,
  }: {
    quiet: boolean;
  }) {
    const status = yield* checkpoint.status;
    const now = yield* Clock.currentTimeMillis;
    render(
      <DatabaseSection
        view={databaseView(status, new Date(now))}
        quiet={quiet}
        actions={databaseActions}
      />,
      database,
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const element of [obsidian, database]) render(null, element);
    }),
  );
  yield* drawObsidian;
  yield* drawDatabase({ quiet: false });
  yield* Stream.mergeAll(
    [LIVE_UPDATES, ADDRESS, OPEN_IN].map((key) => prefs.changes(key)),
    { concurrency: "unbounded" },
  ).pipe(
    Stream.runForEach(() => drawObsidian),
    Effect.forkScoped,
  );
  yield* Stream.merge(checkpoint.changes, prefs.changes(AUTOMATIC)).pipe(
    Stream.runForEach(() => drawDatabase({ quiet: false })),
    Effect.forkScoped,
  );
  yield* Effect.sleep("1 minute").pipe(
    Effect.andThen(drawDatabase({ quiet: true })),
    Effect.forever,
    Effect.forkScoped,
  );
});

export const layerSettingsPane = Layer.effectDiscard(
  Effect.flatMap(Effect.service(PrefsPaneEvents), (panes) =>
    panes.each(attachSettings),
  ),
).pipe(Layer.provide(layerPrefsPaneEvents));
