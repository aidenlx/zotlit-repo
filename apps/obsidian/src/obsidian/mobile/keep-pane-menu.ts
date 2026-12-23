import { Effect, Layer, Option, Stream } from "effect";
import type { View } from "obsidian";

import { ATTACHMENT_SOURCE_OWNER } from "@zotlit/annotations/obsidian/pdf-reader/attachment-source.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ReaderConnection,
  whileConnected,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import {
  readsReadable,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import { addItemEntries, KeepOnDevice } from "./keep-on-device.ts";
import { itemKeyOf } from "./open-attachment.ts";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type ReaderExtension = Parameters<ReaderApi["addExtension"]>[0];

const KEEP_EXTENSION_ID = "zotlit-keep-on-device";

export const layerKeepPaneMenu = Layer.effectDiscard(
  Effect.gen(function* () {
    const keepOption = yield* KeepOnDevice;
    if (Option.isNone(keepOption)) return;
    const keep = keepOption.value;
    const library = yield* LibrarySource;
    const reads = yield* ZoteroReads;
    const connection = yield* ReaderConnection;
    const workspace = yield* Workspace;
    const bridge = yield* scopedBridge;
    const scope = yield* Effect.scope;
    const viewItems = new Map<View, string>();

    const itemOf = (key: string): Effect.Effect<Option.Option<string>> => {
      const attachment = parseIndexedKey(key);
      if (attachment === null) return Effect.succeedNone;
      return Effect.map(
        itemKeyOf(library.reads, attachment, key),
        Option.map((itemKey) => formatIndexedKey(itemKey, attachment.groupID)),
      );
    };
    const lookups = Stream.mergeAll(
      [
        Stream.succeed(undefined),
        changed(reads),
        reads.changes.pipe(
          Stream.map((state) => readsReadable(state)),
          Stream.changes,
          Stream.filter((readable) => readable),
          Stream.as(undefined),
        ),
      ],
      { concurrency: "unbounded" },
    );

    yield* workspace.onLeafMenu((menu, leaf) => {
      const itemKey = viewItems.get(leaf.view);
      return itemKey === undefined
        ? Effect.void
        : addItemEntries(menu, itemKey, {
            keep,
            run: (effect) => bridge.runAndForget(effect),
            section: MENU_SECTION.action,
          });
    });

    const extension: ReaderExtension = {
      id: KEEP_EXTENSION_ID,
      attachSource: ({ host }) => {
        const view = host.view;
        if (host.source.owner !== ATTACHMENT_SOURCE_OWNER || view === null)
          return;
        const stop = bridge.subscribe(
          Stream.mapEffect(lookups, () => itemOf(host.source.key)),
          Option.match({
            onNone: () => viewItems.delete(view),
            onSome: (itemKey) => viewItems.set(view, itemKey),
          }),
        );
        return {
          [Symbol.dispose]: () => {
            stop();
            viewItems.delete(view);
          },
        };
      },
    };
    yield* whileConnected(connection, scope, (api) =>
      Effect.acquireRelease(
        Effect.sync(() => api.addExtension(extension)),
        (remove) => Effect.sync(remove),
      ),
    );
  }),
);
