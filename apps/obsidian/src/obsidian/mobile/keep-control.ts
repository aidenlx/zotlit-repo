import { Effect, Layer, Option, Stream } from "effect";
import type { View } from "obsidian";

import {
  renderIconButton,
  updateIconButton,
} from "@zotlit/annotations/obsidian/pdf-annotation-editor/icon-button.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ReaderConnection,
  whileConnected,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { Workspace } from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { MENU_SECTION } from "@zotlit/plugin-kernel/menu-section.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import {
  readsReadable,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { ItemFiles, ToolbarLook } from "./item-files.ts";
import { itemLook } from "./item-files.ts";
import { addItemEntries, KeepOnDevice } from "./keep-on-device.ts";
import { itemKeyOf, SOURCE_OWNER } from "./open-attachment.ts";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type ReaderExtension = Parameters<ReaderApi["addExtension"]>[0];

type SourceItem =
  | { readonly kind: "item"; readonly itemKey: string }
  | { readonly kind: "unnamed" };

type ControlState =
  | { readonly kind: "unnamed" }
  | {
      readonly kind: "item";
      readonly itemKey: string;
      readonly state: ItemFiles;
    };

const unnamedLook = (): ToolbarLook & { readonly disabled: true } => ({
  icon: "arrow-down-to-line",
  tooltip: m.keep_control_unnamed(),
  pressed: false,
  disabled: true,
  text: "",
  tap: "keep",
});

const lookOf = (state: ControlState) =>
  state.kind === "unnamed" ? unnamedLook() : itemLook(state.state).toolbar;

const UNNAMED: SourceItem = { kind: "unnamed" };

const KEEP_CONTROL_ID = "zotlit-keep-on-device";

export const layerKeepControl = Layer.effectDiscard(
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

    const itemOf = (key: string): Effect.Effect<SourceItem> => {
      const attachment = parseIndexedKey(key);
      if (attachment === null) return Effect.succeed(UNNAMED);
      return Effect.map(
        itemKeyOf(library.reads, attachment, key),
        Option.match({
          onNone: () => UNNAMED,
          onSome: (itemKey): SourceItem => ({
            kind: "item",
            itemKey: formatIndexedKey(itemKey, attachment.groupID),
          }),
        }),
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
    const statesOf = (key: string) =>
      Stream.zipLatest(
        Stream.mapEffect(lookups, () => itemOf(key)),
        keep.changes,
      ).pipe(
        Stream.mapEffect(([item]) =>
          item.kind === "unnamed"
            ? Effect.succeed<ControlState>({ kind: "unnamed" })
            : Effect.map(keep.watch(item.itemKey), (state): ControlState => ({
                kind: "item",
                itemKey: item.itemKey,
                state,
              })),
        ),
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
      id: KEEP_CONTROL_ID,
      attachSource: ({ reader, host }) => {
        if (host.source.owner !== SOURCE_OWNER) return;
        let current: ControlState | null = null;
        const root = reader.slot("toolbar-end").createDiv({
          cls: [cn("zt:flex"), cn("zt:items-center"), cn("zt:gap-0.5")],
        });
        root.hidden = true;
        const button = renderIconButton(
          root,
          { icon: "arrow-down-to-line", tooltip: m.keep_menu_keep() },
          () => {
            if (current?.kind === "item")
              bridge.runAndForget(
                keep.send(current.itemKey, lookOf(current).tap),
              );
          },
        );
        const text = root.createSpan({
          cls: [cn("zt:text-xs"), cn("zt:text-muted-foreground")],
        });
        const stop = bridge.subscribe(statesOf(host.source.key), (state) => {
          current = state;
          if (host.view !== null) {
            if (state.kind === "item") viewItems.set(host.view, state.itemKey);
            else viewItems.delete(host.view);
          }
          root.hidden = false;
          const look = lookOf(state);
          updateIconButton(button, look);
          text.setText(look.text);
        });
        return {
          [Symbol.dispose]: () => {
            stop();
            if (host.view !== null) viewItems.delete(host.view);
            root.remove();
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
