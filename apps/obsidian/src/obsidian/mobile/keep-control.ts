import { Effect, Layer, Option, Stream } from "effect";

import type { IconButtonSpec } from "@zotlit/annotations/obsidian/pdf-annotation-editor/icon-button.ts";
import {
  renderIconButton,
  updateIconButton,
} from "@zotlit/annotations/obsidian/pdf-annotation-editor/icon-button.ts";
import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import {
  ReaderConnection,
  whileConnected,
} from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import { scopedBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { KeepStop } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import { changed } from "@zotlit/zotero-reads/client/events.ts";
import {
  readsReadable,
  ZoteroReads,
} from "@zotlit/zotero-reads/client/service.ts";
import { parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { KeepOnDeviceShape, KeepStatus } from "./keep-on-device.ts";
import { KeepOnDevice, percentOf, stopNotice } from "./keep-on-device.ts";
import { itemKeyOf, SOURCE_OWNER } from "./open-attachment.ts";

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type ReaderExtension = Parameters<ReaderApi["addExtension"]>[0];

/**
 * The Zotero item of the PDF that a source view of ZotLit shows, named from
 * the source key (the indexed attachment key) by the lookup that Open uses.
 *
 * | Kind | Why |
 * |---|---|
 * | `item` | The top-level item of My Library that holds the PDF. |
 * | `group` | A group library: ZotLit Cloud holds My Library only, so the menu of the item has no Keep row either. |
 * | `unnamed` | The replica cannot name the item, so nothing can be kept. |
 */
export type SourceItem =
  | { readonly kind: "item"; readonly itemKey: string }
  | { readonly kind: "group" }
  | { readonly kind: "unnamed" };

/**
 * What the Keep control in the Reader's toolbar shows for the item of the
 * open PDF. It is a function of the item, the kept set and the download of
 * the item, and holds no state of its own, so the control and the menu of a
 * literature note always show the same.
 */
export type KeepControlState =
  | { readonly kind: "unnamed" }
  | { readonly kind: "not-kept"; readonly itemKey: string }
  | { readonly kind: "kept"; readonly itemKey: string }
  | {
      readonly kind: "downloading";
      readonly itemKey: string;
      readonly percent: number;
    }
  | {
      readonly kind: "stopped";
      readonly itemKey: string;
      readonly reason: KeepStop;
    };

/** The state of the control, or null where it is absent: a group item. */
export function keepControlState(
  item: SourceItem,
  status: (itemKey: string) => KeepStatus,
): KeepControlState | null {
  if (item.kind === "group") return null;
  if (item.kind === "unnamed") return { kind: "unnamed" };
  const { itemKey } = item;
  const current = status(itemKey);
  if (!current.kept) return { kind: "not-kept", itemKey };
  const { download } = current;
  if (download?.state === "running")
    return { kind: "downloading", itemKey, percent: percentOf(download) };
  if (download?.state === "failed")
    return { kind: "stopped", itemKey, reason: download.reason };
  return { kind: "kept", itemKey };
}

const NO_ACTIONS = { signIn: () => {}, open: () => {} };

/** The look of the control in a state, and the text beside its icon. */
export function keepControlLook(
  state: KeepControlState,
): IconButtonSpec & { readonly text: string } {
  switch (state.kind) {
    case "unnamed":
      return {
        icon: "arrow-down-to-line",
        tooltip: m.keep_control_unnamed(),
        pressed: false,
        disabled: true,
        text: "",
      };
    case "not-kept":
      return {
        icon: "arrow-down-to-line",
        tooltip: m.keep_menu_keep(),
        pressed: false,
        text: "",
      };
    case "kept":
      return {
        icon: "circle-check",
        tooltip: m.keep_control_kept(),
        pressed: true,
        text: "",
      };
    case "downloading":
      return {
        icon: "circle-stop",
        tooltip: m.keep_menu_stop({ percent: state.percent }),
        pressed: true,
        text: `${state.percent}%`,
      };
    case "stopped":
      return {
        icon: "circle-alert",
        tooltip: m.keep_control_stopped({
          reason: stopNotice(state.reason, NO_ACTIONS).title,
        }),
        pressed: true,
        text: "",
      };
  }
}

/** What a tap does: keep an item that is not kept, else stop keeping it. */
function tapOf(state: KeepControlState, keep: KeepOnDeviceShape) {
  switch (state.kind) {
    case "unnamed":
      return null;
    case "not-kept":
      return keep.keep(state.itemKey);
    default:
      return keep.release(state.itemKey);
  }
}

const UNNAMED: SourceItem = { kind: "unnamed" };

export const KEEP_CONTROL_ID = "zotlit-keep-on-device";

/**
 * Keep on this device in the `toolbar-end` of each source view of ZotLit, while
 * the ZotLit Reader is connected. A build with no ZotLit Cloud adds none.
 */
export const layerKeepControl = Layer.effectDiscard(
  Effect.gen(function* () {
    const keepOption = yield* KeepOnDevice;
    if (Option.isNone(keepOption)) return;
    const keep = keepOption.value;
    const library = yield* LibrarySource;
    const reads = yield* ZoteroReads;
    const connection = yield* ReaderConnection;
    const bridge = yield* scopedBridge;
    const scope = yield* Effect.scope;

    const itemOf = (key: string): Effect.Effect<SourceItem> => {
      const attachment = parseIndexedKey(key);
      if (attachment === null) return Effect.succeed(UNNAMED);
      if (attachment.groupID !== null) return Effect.succeed({ kind: "group" });
      return Effect.map(
        itemKeyOf(library.reads, attachment, key),
        Option.match({
          onNone: () => UNNAMED,
          onSome: (itemKey): SourceItem => ({ kind: "item", itemKey }),
        }),
      );
    };
    /** The control asks the replica again when the library changes or becomes readable. */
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
        Stream.map(([item]) =>
          keepControlState(item, (itemKey) => keep.status(itemKey)),
        ),
      );

    const extension: ReaderExtension = {
      id: KEEP_CONTROL_ID,
      attachSource: ({ reader, host }) => {
        if (host.source.owner !== SOURCE_OWNER) return;
        let current: KeepControlState | null = null;
        const root = reader.slot("toolbar-end").createDiv({
          cls: [cn("zt:flex"), cn("zt:items-center"), cn("zt:gap-0.5")],
        });
        root.hidden = true;
        const button = renderIconButton(
          root,
          { icon: "arrow-down-to-line", tooltip: m.keep_menu_keep() },
          () => {
            const tap = current && tapOf(current, keep);
            if (tap) bridge.runAndForget(tap);
          },
        );
        const text = root.createSpan({
          cls: [cn("zt:text-xs"), cn("zt:text-muted-foreground")],
        });
        const stop = bridge.subscribe(statesOf(host.source.key), (state) => {
          current = state;
          root.hidden = state === null;
          if (state === null) return;
          const look = keepControlLook(state);
          updateIconButton(button, look);
          text.setText(look.text);
        });
        return {
          [Symbol.dispose]: () => {
            stop();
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
