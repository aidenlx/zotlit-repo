import { expect, it } from "@effect/vitest";
import type { Context } from "effect";
import { Effect, Layer, Option, Stream } from "effect";
// @vitest-environment happy-dom

import {
  ExcerptPreparation,
  renderUntilNoDrafts,
} from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type { ExcerptPreparationReads } from "@zotlit/annotations/obsidian/excerpt-image/preparation.ts";
import type { Annotation } from "@zotlit/db";
import { emptyStates } from "@zotlit/library-view/obsidian/library/empty-state.ts";
import { LibraryViewHost } from "@zotlit/library-view/obsidian/library/host-port.ts";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { layerHost } from "@zotlit/obsidian-kit/__fixtures__/obsidian-host-app.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import {
  formatSyncTime,
  viewOf,
} from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { syncActionOf } from "@zotlit/plugin-services/obsidian/library-source/sync-action.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { annotationOpenUri } from "@zotlit/zotero-types/uri";

import { KeepOnDevice } from "./keep-on-device.ts";
import { MobileOpens } from "./open-attachment.ts";
import { makeOpens } from "./open-progress.ts";
import { mobileStandIns } from "./stand-ins.ts";

const layerOf = <I, R = Notifier>(
  tag: Context.Key<I, unknown>,
): Layer.Layer<I, never, R> => {
  const group = mobileStandIns.find(({ provides }) => provides.includes(tag));
  if (!group) throw new Error(`No stand-in provides ${tag.key}`);
  return group.layer as Layer.Layer<I>;
};

it("names each stand-in group once", () => {
  const names = mobileStandIns.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
});

const phoneHost = (status: OnlineLibraryStatus) =>
  Effect.service(LibraryViewHost).pipe(
    Effect.provide(
      layerOf<
        LibraryViewHost,
        LibrarySource | KeepOnDevice | MobileOpens | Notifier
      >(LibraryViewHost).pipe(
        Layer.provide([
          Layer.succeed(
            LibrarySource,
            stubService<LibrarySource["Service"]>("LibrarySource", {
              active: "web-api",
              stopSync: Effect.void,
              viewChanges: Stream.concat(
                Stream.succeed(
                  viewOf({
                    selected: "web-api",
                    status,
                    replace: null,
                    removal: false,
                  }),
                ),
                Stream.never,
              ),
            }),
          ),
          Layer.succeed(KeepOnDevice, KeepOnDevice.of(Option.none())),
          Layer.succeed(
            MobileOpens,
            MobileOpens.of({
              opens: makeOpens(() => 0),
              openItem: () => {},
              stop: () => {},
            }),
          ),
          testNotifier().layer,
        ]),
      ),
    ),
  );

const shownOn = (status: OnlineLibraryStatus) =>
  Effect.flatMap(phoneHost(status), ({ recovery }) =>
    Effect.map(Stream.runHead(emptyStates(recovery)), (shown) =>
      Option.getOrThrow(shown),
    ),
  );

it.effect(
  "gives the Library View no Welcome, no files on the device where Keep on this device is absent, and the online library as its recovery",
  () =>
    Effect.gen(function* () {
      const { welcome, recovery, onDevice } = yield* phoneHost({
        kind: "no-key",
      });
      expect(Option.isNone(welcome)).toBe(true);
      expect(Option.isNone(onDevice)).toBe(true);
      expect(recovery.kind).toBe("online-library");
    }),
);

it.effect(
  "asks for the Zotero API key where none is set, with the action that opens the key",
  () =>
    Effect.gen(function* () {
      const shown = yield* shownOn({ kind: "no-key" });
      expect({ action: shown.action?.kind, more: shown.more }).toEqual({
        action: "open-key",
        more: [],
      });
    }),
);

it.effect(
  "shows a key that Zotero refuses before the first sync, with the action that opens the key",
  () =>
    Effect.gen(function* () {
      const shown = yield* shownOn({
        kind: "running",
        sync: {
          state: "ready",
          syncing: false,
          syncId: null,
          waitingForReaders: false,
          problem: { _tag: "key-invalid", message: "Forbidden" },
          progress: null,
          zoteroLocale: "en-US",
          unconsentedUserID: null,
          libraries: [],
          groupVersions: {},
        },
        account: null,
        serverSchemaVersion: null,
      });
      expect({ action: shown.action?.kind, more: shown.more }).toEqual({
        action: "open-key",
        more: [],
      });
    }),
);

it.effect(
  "gives the Library View a sync action that follows the online library and syncs it",
  () => {
    const notifier = testNotifier();
    const view = viewOf({
      selected: "web-api",
      status: { kind: "no-key" },
      replace: null,
      removal: false,
    });
    let syncs = 0;
    const source = stubService<LibrarySource["Service"]>("LibrarySource", {
      active: "web-api",
      view: Effect.succeed(view),
      viewChanges: Stream.concat(Stream.succeed(view), Stream.never),
      syncNow: Effect.sync(() => {
        syncs += 1;
      }),
      stopSync: Effect.void,
    });
    return Effect.gen(function* () {
      const { sync } = yield* LibraryViewHost;
      const { changes, run } = Option.getOrThrowWith(
        sync,
        () => new Error("The Library View got no sync action"),
      );
      const [first] = yield* Stream.runCollect(Stream.take(changes, 1));
      expect(first).toEqual(syncActionOf(view, formatSyncTime));
      yield* run;
      expect(syncs).toBe(1);
    }).pipe(
      Effect.provide(
        layerOf<
          LibraryViewHost,
          LibrarySource | KeepOnDevice | MobileOpens | Notifier
        >(LibraryViewHost).pipe(
          Layer.provide([
            Layer.succeed(LibrarySource, source),
            Layer.succeed(KeepOnDevice, KeepOnDevice.of(Option.none())),
            Layer.succeed(
              MobileOpens,
              MobileOpens.of({
                opens: makeOpens(() => 0),
                openItem: () => {},
                stop: () => {},
              }),
            ),
            notifier.layer,
          ]),
        ),
      ),
    );
  },
);

it.effect(
  "names the image of an image annotation as unavailable in a new note, with its link to Zotero",
  () =>
    Effect.gen(function* () {
      const excerpts = yield* (yield* ExcerptPreparation).forNote({
        reads: stubService<ExcerptPreparationReads>("reads", {}),
        notePath: "Papers/Lovelace.md",
        settings: stubService<Settings>("Settings", {}),
      });
      const link = excerpts.annotationImageLink(
        stubService<Annotation>("Annotation", {
          type: 3,
          key: "FDRFQ7C2",
          indexedKey: "FDRFQ7C2",
          parentKey: "RGRPDF24",
          groupID: null,
          pageLabel: "3",
        }),
      );
      const text = yield* renderUntilNoDrafts(
        excerpts,
        Effect.sync(() => link?.()),
      );
      expect(text).toContain(
        annotationOpenUri({
          attachmentKey: "RGRPDF24",
          annotationKey: "FDRFQ7C2",
          groupID: null,
          pageLabel: "3",
        }),
      );
      expect(excerpts.summary()).toMatchObject({ unavailable: 1 });
    }).pipe(
      Effect.provide(
        layerOf<ExcerptPreparation, never>(ExcerptPreparation).pipe(
          Layer.provide(layerHost()),
        ),
      ),
    ),
);
