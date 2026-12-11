import type {
  FileSyncSource,
  FileSyncSourceId,
  LibraryKind,
} from "#core/attachment-file/file-sync.ts";
import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { layerDeviceStorageFrom } from "@zotlit/obsidian-kit/obsidian-device-storage.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { FileSync, layerFileSync } from "./file-sync.ts";

import { FILE_SYNC_SOURCE_KEY } from "#core/attachment-file/file-sync.ts";

const sourceOf = (id: FileSyncSourceId): FileSyncSource =>
  stubService<FileSyncSource>(`source ${id}`, { id, shape: "ranged" });

/** A FileSync over `offered`, with the device key of the vault in `device`. */
const fileSyncWith = (
  offered: readonly FileSyncSourceId[],
  device: Map<string, unknown>,
) => {
  const notifier = testNotifier();
  const layer = layerFileSync(
    Effect.succeed(offered.map(sourceOf)),
    Effect.succeed("zotlit-cloud"),
  ).pipe(
    Layer.provide([
      notifier.layer,
      layerDeviceStorageFrom({
        loadLocalStorage: (key) => device.get(key) ?? null,
        saveLocalStorage: (key, value) => {
          if (value) device.set(key, value);
          else device.delete(key);
        },
        keys: () => [...device.keys()],
      }),
    ]),
  );
  return { layer, notifier };
};

/** The id of the source that reads `library`, or why none does. */
const readFrom = (library: LibraryKind) =>
  Effect.flatMap(FileSync, (sync) =>
    Effect.map(sync.resolve(library), (resolution) =>
      resolution.kind === "source" ? resolution.source.id : resolution.kind,
    ),
  );

it.effect(
  "falls back from a stored choice that the build cannot offer, says so once, and keeps the choice",
  () =>
    Effect.gen(function* () {
      const device = new Map<string, unknown>([
        [FILE_SYNC_SOURCE_KEY, "webdav"],
      ]);
      const { layer, notifier } = fileSyncWith(["zotlit-cloud"], device);
      const reads = yield* Effect.all(
        [
          readFrom("my-library"),
          readFrom("my-library"),
          readFrom("my-library"),
        ],
        { concurrency: 1 },
      ).pipe(Effect.provide(layer));

      expect({
        reads,
        notices: notifier.notices.map(({ messages }) =>
          noticeText(messages.at(-1)!),
        ),
        stored: device.get(FILE_SYNC_SOURCE_KEY),
      }).toEqual({
        reads: ["zotlit-cloud", "zotlit-cloud", "zotlit-cloud"],
        notices: [
          m.notice_file_sync_fallback({
            chosen: m.settings_file_sync_webdav(),
            source: m.settings_file_sync_zotlit_cloud(),
          }),
        ],
        stored: "webdav",
      });
    }),
);

it.effect(
  "reads the default with no choice or an unreadable one, and the chosen source once it is stored",
  () =>
    Effect.gen(function* () {
      const device = new Map<string, unknown>([
        [FILE_SYNC_SOURCE_KEY, "dropbox"],
      ]);
      const { layer, notifier } = fileSyncWith(
        ["webdav", "zotlit-cloud", "zotero-storage"],
        device,
      );
      const seen = yield* Effect.gen(function* () {
        const sync = yield* FileSync;
        const unreadable = yield* readFrom("my-library");
        device.delete(FILE_SYNC_SOURCE_KEY);
        const none = yield* readFrom("my-library");
        yield* sync.choose("zotero-storage");
        const chosen = yield* readFrom("my-library");
        const choice = yield* sync.choice;
        const group = yield* readFrom("group");
        return {
          offered: sync.offered.map(({ id }) => id),
          unreadable,
          none,
          chosen,
          choice,
          group,
        };
      }).pipe(Effect.provide(layer));

      expect({ ...seen, notices: notifier.notices.length }).toEqual({
        offered: ["zotero-storage", "zotlit-cloud", "webdav"],
        unreadable: "zotlit-cloud",
        none: "zotlit-cloud",
        chosen: "zotero-storage",
        choice: "zotero-storage",
        group: "zotero-storage",
        notices: 0,
      });
    }),
);

it.effect(
  "tells no fallback when the build offers no source, and keeps the stored choice",
  () =>
    Effect.gen(function* () {
      const device = new Map<string, unknown>([
        [FILE_SYNC_SOURCE_KEY, "zotlit-cloud"],
      ]);
      const { layer, notifier } = fileSyncWith([], device);
      const reads = yield* Effect.all(
        [readFrom("my-library"), readFrom("group")],
        { concurrency: 1 },
      ).pipe(Effect.provide(layer));

      expect({
        reads,
        notices: notifier.notices.length,
        stored: device.get(FILE_SYNC_SOURCE_KEY),
      }).toEqual({
        reads: ["no-source", "no-source"],
        notices: 0,
        stored: "zotlit-cloud",
      });
    }),
);
