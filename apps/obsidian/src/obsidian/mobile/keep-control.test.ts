// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import type { Option } from "effect";
import {
  Deferred,
  Effect,
  Exit,
  Layer,
  PubSub,
  Queue,
  Scope,
  Stream,
} from "effect";
import { afterEach, vi } from "vitest";

import type { ReaderConnectionState } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { ReaderConnection } from "@zotlit/annotations/obsidian/reader-connection/service.ts";
import { Menu } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { KEPT_ITEMS_KEY } from "@zotlit/plugin-services/core/attachment-file/keep.ts";
import type { FileMenuContext } from "@zotlit/plugin-services/obsidian/file-menu.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { ZoteroReadsEvent } from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";

import { serveR2, attachmentSources } from "./__fixtures__/file-sources.ts";
import {
  ITEM,
  FIRST,
  LATER,
  fileOf,
  keepWith,
  until,
  someKeep,
  statusWhen,
  settled,
  isDone,
  keepToEnd,
  noticeShown,
  rowsOf,
  KEEP_ROW,
  KEPT_ROW,
  RETRY_ROW,
  stopRow,
} from "./__fixtures__/keep-stand.ts";
import { layerKeepControl } from "./keep-control.ts";
import type { KeepOnDeviceShape } from "./keep-on-device.ts";
import { KeepOnDevice, keepFileMenu } from "./keep-on-device.ts";
import { SOURCE_OWNER } from "./open-attachment.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

type ReaderApi = Extract<ReaderConnectionState, { status: "connected" }>["api"];
type ControlExtension = Parameters<ReaderApi["addExtension"]>[0];
type SourceContext = Parameters<
  NonNullable<ControlExtension["attachSource"]>
>[0];

interface SourceTab {
  readonly key: string;
  readonly owner: string | null;
  readonly slot: HTMLElement;
  readonly attached: Map<ControlExtension, Disposable | void>;
}

interface ControlStand {
  /** The read of the replica that names the item of an attachment fails. */
  readonly replicaFails?: boolean;
  /** What the Reader connection goes through: connected once by default. */
  readonly connection?: Stream.Stream<"connected" | "absent">;
}

/**
 * The Keep control over `t.keep`, beside a stand-in of the ZotLit Reader
 * that attaches each extension to its source tabs as the Reader does: at
 * once to a tab that opens, late to the tabs open when it is added, and off
 * at close and at remove.
 */
const controlWith = Effect.fnUntraced(function* (
  t: {
    readonly keep: Option.Option<KeepOnDeviceShape>;
    readonly events: PubSub.PubSub<ZoteroReadsEvent>;
  },
  stand: ControlStand = {},
  scope?: Scope.Scope,
) {
  const extensions: ControlExtension[] = [];
  const tabs = new Set<SourceTab>();
  const added = { count: 0, removed: 0 };
  /** Offered each time the layer removes its extension. */
  const removals = yield* Queue.unbounded<void>();
  const attach = (tab: SourceTab, extension: ControlExtension) => {
    const context: SourceContext = {
      reader: stubService<SourceContext["reader"]>("PdfReader", {
        slot: () => tab.slot,
      }),
      host: {
        kind: "view",
        source: { key: tab.key, name: `${tab.key}.pdf`, owner: tab.owner },
        view: null,
        restored: false,
        unloading: () => false,
      },
      subpath: null,
    };
    tab.attached.set(extension, extension.attachSource?.(context));
  };
  const detach = (tab: SourceTab, extension: ControlExtension) => {
    tab.attached.get(extension)?.[Symbol.dispose]();
    tab.attached.delete(extension);
  };
  const api = stubService<ReaderApi>("ReaderApi", {
    addExtension: (extension) => {
      added.count++;
      extensions.push(extension);
      for (const tab of tabs) attach(tab, extension);
      return () => {
        added.removed++;
        extensions.splice(extensions.indexOf(extension), 1);
        for (const tab of tabs) detach(tab, extension);
        Queue.offerUnsafe(removals, undefined);
      };
    },
  });
  const connected: ReaderConnectionState = { status: "connected", api };
  const layer = layerKeepControl.pipe(
    Layer.provide([
      Layer.succeed(KeepOnDevice, KeepOnDevice.of(t.keep)),
      Layer.succeed(
        LibrarySource,
        stubService<LibrarySource["Service"]>("LibrarySource", {
          reads: stubService<LibrarySource["Service"]["reads"]>("ZoteroReads", {
            AttachmentSources: attachmentSources(stand),
          }),
        }),
      ),
      Layer.succeed(
        ZoteroReads,
        stubService<ZoteroReads["Service"]>("ZoteroReads", {
          events: Stream.fromPubSub(t.events),
          changes: Stream.never,
        }),
      ),
      Layer.succeed(
        ReaderConnection,
        ReaderConnection.of({
          current: Effect.succeed(connected),
          changes: (stand.connection ?? Stream.make("connected")).pipe(
            Stream.map((status) =>
              status === "connected" ? connected : { status },
            ),
          ),
        }),
      ),
    ]),
  );
  if (scope) yield* Layer.buildWithScope(layer, scope);
  else yield* Layer.build(layer);
  const open = (key: string, owner: string | null = SOURCE_OWNER) => {
    const tab: SourceTab = {
      key,
      owner,
      slot: createDiv(),
      attached: new Map(),
    };
    tabs.add(tab);
    for (const extension of extensions) attach(tab, extension);
    return {
      slot: tab.slot,
      close: () => {
        for (const extension of extensions) detach(tab, extension);
        tabs.delete(tab);
      },
    };
  };
  return { open, extensions, added, removals };
});

/** What the control in `slot` shows, or null when it shows none. */
const controlOf = (slot: HTMLElement) => {
  const root = slot.firstElementChild;
  if (root === null || !root.instanceOf(HTMLElement) || root.hidden === true)
    return null;
  const button = root.querySelector<HTMLElement>("[role=button]")!;
  return {
    label: button.getAttribute("aria-label"),
    pressed: button.getAttribute("aria-pressed") === "true",
    disabled: button.getAttribute("aria-disabled") === "true",
    text: root.lastElementChild?.textContent ?? "",
  };
};

const tap = (slot: HTMLElement) =>
  slot.querySelector<HTMLElement>("[role=button]")!.click();

/**
 * Waits until the control in `slot` shows `want`, after the case took the
 * signal of the state that it renders from: the control renders on its own
 * subscription to Keep and the replica, which gives no signal of a render.
 */
const shows = (slot: HTMLElement, want: unknown) =>
  until(() => expect(controlOf(slot)).toEqual(want));

/** Selects the row titled `title` in the file menu of the literature note. */
const selectInMenu = Effect.fnUntraced(function* (
  keep: Option.Option<KeepOnDeviceShape>,
  title: string,
) {
  const menu = new Menu();
  const ran: Effect.Effect<Exit.Exit<unknown, unknown>>[] = [];
  keepFileMenu(keep, {
    runSync: Effect.runSync,
    runAndForget: (effect) => {
      ran.push(Effect.exit(effect));
    },
  })(
    menu as never,
    stubService<FileMenuContext>("FileMenuContext", { itemKey: ITEM }),
  );
  menu.items.find((item) => item.title === title)?.click();
  for (const effect of ran) {
    const exit = yield* effect;
    expect(Exit.isSuccess(exit)).toBe(true);
  }
});

const NOT_KEPT = {
  label: m.keep_menu_keep(),
  pressed: false,
  disabled: false,
  text: "",
};
const KEPT = {
  label: m.keep_control_kept(),
  pressed: true,
  disabled: false,
  text: "",
};

it.effect(
  "shows in the Reader what the menu of the literature note shows, and each follows a keep or a stop in the other with no reload",
  () =>
    Effect.gen(function* () {
      const { r2 } = serveR2(fileOf);
      const t = yield* keepWith();
      const keep = someKeep(t.keep);
      const c = yield* controlWith(t);
      const tab = c.open(FIRST);
      const RUNNING = {
        label: m.keep_menu_stop({ percent: 40 }),
        pressed: true,
        disabled: false,
        text: "40%",
      };

      yield* shows(tab.slot, NOT_KEPT);
      const unkeptMenu = yield* rowsOf(keep);
      r2.holdFrom = 2;
      tap(tab.slot);
      yield* r2.requested(4);
      yield* shows(tab.slot, RUNNING);
      const runningMenu = yield* rowsOf(keep);
      tap(tab.slot);
      yield* noticeShown(t, m.keep_notice_cancelled());
      yield* shows(tab.slot, NOT_KEPT);
      const stoppedMenu = yield* rowsOf(keep);
      r2.holdFrom = Number.POSITIVE_INFINITY;
      r2.release();
      yield* selectInMenu(t.keep, m.keep_menu_keep());
      yield* settled(keep);
      yield* shows(tab.slot, KEPT);
      yield* selectInMenu(t.keep, m.keep_menu_keep());
      yield* shows(tab.slot, NOT_KEPT);

      expect({
        unkeptMenu,
        runningMenu,
        stoppedMenu,
        kept: (yield* keep.status(ITEM)).kept,
        device: t.device.loadLocalStorage(KEPT_ITEMS_KEY),
      }).toEqual({
        unkeptMenu: [KEEP_ROW],
        runningMenu: [stopRow(40)],
        stoppedMenu: [KEEP_ROW],
        kept: false,
        device: null,
      });
    }),
);

it.effect(
  "shows a download that stopped with its reason, as the menu does, also for a signed-out account and a plan that ended",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const signedOut = yield* keepWith();
      signedOut.account.plan = "signed-out";
      const ended = yield* keepWith({
        locate: () =>
          Effect.succeed({
            kind: "unavailable",
            reason: { kind: "plan-required" },
          }),
      });
      const stoppedLook = (reason: string) => ({
        label: m.keep_control_stopped({ reason }),
        pressed: true,
        disabled: false,
        text: "",
      });
      const looks = [];
      for (const [t, reason] of [
        [signedOut, m.keep_stop_signed_out()],
        [ended, m.keep_stop_plan_required()],
      ] as const) {
        const keep = someKeep(t.keep);
        const tab = (yield* controlWith(t)).open(FIRST);
        yield* shows(tab.slot, NOT_KEPT);
        tap(tab.slot);
        yield* statusWhen(
          keep,
          (status) => status.kept && status.download?.state === "failed",
        );
        yield* shows(tab.slot, stoppedLook(reason));
        const menu = yield* rowsOf(keep);
        looks.push({ control: controlOf(tab.slot), menu });
      }

      expect(looks).toEqual([
        {
          control: stoppedLook(m.keep_stop_signed_out()),
          menu: [KEPT_ROW, RETRY_ROW],
        },
        {
          control: stoppedLook(m.keep_stop_plan_required()),
          menu: [KEPT_ROW, RETRY_ROW],
        },
      ]);
    }),
);

it.effect(
  "follows the item: two PDFs of one item show the same state, and a keep from one shows in both",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const c = yield* controlWith(t);
      const first = c.open(FIRST);
      const later = c.open(LATER);
      yield* shows(first.slot, NOT_KEPT);
      yield* shows(later.slot, NOT_KEPT);
      tap(first.slot);
      yield* statusWhen(someKeep(t.keep), isDone(1));
      yield* shows(first.slot, KEPT);
      yield* shows(later.slot, KEPT);

      expect({
        first: controlOf(first.slot),
        later: controlOf(later.slot),
        device: t.device.loadLocalStorage(KEPT_ITEMS_KEY),
      }).toEqual({ first: KEPT, later: KEPT, device: [ITEM] });
    }),
);

it.effect(
  "attaches only to a source view of ZotLit, a group item's too: none on another plugin's source or a source with no owner, none on a vault PDF",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const c = yield* controlWith(t);
      const ours = c.open(FIRST);
      const other = c.open(FIRST, "other-plugin");
      const unowned = c.open(FIRST, null);
      const group = c.open(`${FIRST}g118`);
      yield* shows(ours.slot, NOT_KEPT);
      yield* shows(group.slot, NOT_KEPT);

      expect({
        ours: controlOf(ours.slot),
        other: other.slot.childElementCount,
        unowned: unowned.slot.childElementCount,
        group: controlOf(group.slot),
        groupMenu: yield* rowsOf(someKeep(t.keep), "PRNT2345g118"),
        vault: c.extensions.map((extension) => [
          extension.id,
          "attach" in extension,
        ]),
      }).toEqual({
        ours: NOT_KEPT,
        other: 0,
        unowned: 0,
        group: NOT_KEPT,
        groupMenu: [KEEP_ROW],
        vault: [["zotlit-keep-on-device", false]],
      });
    }),
);

it.effect(
  "is disabled with its reason while the replica cannot name the item, writes no key at a tap, and comes on when the library changes",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const replica = { replicaFails: true };
      const tab = (yield* controlWith(t, replica)).open(FIRST);
      const UNNAMED = {
        label: m.keep_control_unnamed(),
        pressed: false,
        disabled: true,
        text: "",
      };
      yield* shows(tab.slot, UNNAMED);
      tap(tab.slot);
      const unnamed = controlOf(tab.slot);
      replica.replicaFails = false;
      yield* PubSub.publish(t.events, { _tag: "changed" });
      yield* shows(tab.slot, NOT_KEPT);

      expect({
        unnamed,
        named: controlOf(tab.slot),
        device: t.device.loadLocalStorage(KEPT_ITEMS_KEY),
      }).toEqual({ unnamed: UNNAMED, named: NOT_KEPT, device: null });
    }),
);

it.effect("adds its control in a build with no ZotLit Cloud", () =>
  Effect.gen(function* () {
    serveR2(fileOf);
    const t = yield* keepWith({ cloud: false });
    const c = yield* controlWith(t);
    const tab = c.open(FIRST);
    yield* shows(tab.slot, NOT_KEPT);

    expect({ added: c.added.count, control: controlOf(tab.slot) }).toEqual({
      added: 1,
      control: NOT_KEPT,
    });
  }),
);

it.effect(
  "gives a tab that was open before ZotLit connected its control when ZotLit connects, and takes it off when the Reader goes",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const connection = yield* Queue.unbounded<"connected" | "absent">();
      const watching = yield* Deferred.make<void>();
      const c = yield* controlWith(t, {
        connection: Stream.fromQueue(connection).pipe(
          Stream.onStart(Deferred.succeed(watching, undefined)),
        ),
      });
      const restored = c.open(FIRST);
      yield* Deferred.await(watching);
      const before = restored.slot.childElementCount;
      yield* Queue.offer(connection, "connected");
      yield* shows(restored.slot, NOT_KEPT);
      yield* Queue.offer(connection, "absent");
      yield* Queue.take(c.removals);

      expect({
        before,
        gone: restored.slot.childElementCount,
        added: c.added,
      }).toEqual({
        before: 0,
        gone: 0,
        added: { count: 1, removed: 1 },
      });
    }),
);

it.effect(
  "comes off when its tab closes and when ZotLit unloads, and follows no change after that",
  () =>
    Effect.gen(function* () {
      serveR2(fileOf);
      const t = yield* keepWith();
      const scope = yield* Scope.make();
      const c = yield* controlWith(t, {}, scope);
      const closed = c.open(FIRST);
      const open = c.open(LATER);
      // A control that stays: it shows when the others would have followed.
      const witness = (yield* controlWith(t)).open(FIRST);
      yield* shows(open.slot, NOT_KEPT);
      yield* shows(witness.slot, NOT_KEPT);
      const closedRoot = closed.slot.firstElementChild!;
      closed.close();
      const afterClose = closed.slot.childElementCount;
      const openRoot = open.slot.firstElementChild!;
      yield* Scope.close(scope, Exit.void);
      const afterUnload = open.slot.childElementCount;
      yield* keepToEnd(t);
      yield* shows(witness.slot, KEPT);

      expect({
        afterClose,
        afterUnload,
        removed: c.added.removed,
        labels: [closedRoot, openRoot].map((root) =>
          root.querySelector("[role=button]")?.getAttribute("aria-label"),
        ),
      }).toEqual({
        afterClose: 0,
        afterUnload: 0,
        removed: 1,
        labels: [m.keep_menu_keep(), m.keep_menu_keep()],
      });
    }),
);
