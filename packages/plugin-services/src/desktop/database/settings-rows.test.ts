import type {
  LibrarySourceKind,
  OtherDataView,
} from "#obsidian/library-source/service.ts";
import type { StoredReplicaFolder } from "#obsidian/library-source/stored-replica.ts";
import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import {
  DateTime,
  Deferred,
  Effect,
  Layer,
  Option,
  Stream,
  SubscriptionRef,
} from "effect";
import type {
  SettingDefinitionItem,
  SettingDefinitionList,
  SettingGroupItem,
} from "obsidian";
import { vi } from "vitest";

import {
  ButtonComponent,
  ConfirmationModal,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { AccountEntry } from "@zotlit/obsidian-kit/account-entry.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";

import { showsCompanionHint } from "./settings-rows.ts";

import { recordingRuns } from "#__fixtures__/setting-tab-harness.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";
import { LibrarySource } from "#obsidian/library-source/service.ts";
import {
  keySecretControl,
  librarySourceItems,
  ONLINE_KEY_ROW_ID,
  onlineLibraryDataItems,
  WEB_API_KEY_CONTROL,
} from "#obsidian/library-source/settings-rows.ts";
import { UnsentLibrary } from "#obsidian/library-source/unsent-library.ts";

it("guides to the Companion only for Immutable Source without a Companion", () => {
  expect(showsCompanionHint("immutable", false)).toBe(true);
  expect(showsCompanionHint("immutable", true)).toBe(false);
  expect(showsCompanionHint("reflink", false)).toBe(false);
  expect(showsCompanionHint("copy", false)).toBe(false);
  expect(showsCompanionHint(null, false)).toBe(false);
});

it.effect(
  "binds the key row to a secret of Obsidian's keychain, and keeps only the secret's name through the library source",
  () =>
    Effect.gen(function* () {
      const calls: string[] = [];
      let keySecret: string | null = null;
      const services = yield* Layer.build(
        Layer.mock(LibrarySource)({
          active: "web-api",
          reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
          kinds: ["file", "web-api"],
          keySecret: Effect.sync(() => keySecret),
          selectKeySecret: (name) =>
            Effect.sync(() => {
              keySecret = name;
              calls.push(`selectKeySecret:${name}`);
            }),
        }),
      );
      expect(keySecretControl.claims(WEB_API_KEY_CONTROL)).toBe(true);
      const readResult = yield* keySecretControl
        .read(WEB_API_KEY_CONTROL)
        .pipe(Effect.provideContext(services));
      expect(readResult).toBe("");
      yield* keySecretControl
        .write(WEB_API_KEY_CONTROL, "zotero-reading-key")
        .pipe(Effect.provideContext(services));
      expect(calls).toEqual(["selectKeySecret:zotero-reading-key"]);
      const selectedSecret = yield* keySecretControl
        .read(WEB_API_KEY_CONTROL)
        .pipe(Effect.provideContext(services));
      expect(selectedSecret).toBe("zotero-reading-key");
    }).pipe(Effect.scoped),
);

function groupRows<K extends string>(
  item: SettingDefinitionItem<K> | undefined,
): SettingGroupItem<K>[] {
  if (!item || !("items" in item) || item.type === "page")
    throw new Error("Expected a group of rows");
  return item.items ?? [];
}

function shown(item: { visible?: boolean | (() => boolean) }): boolean {
  return typeof item.visible === "function"
    ? item.visible()
    : item.visible !== false;
}

function listOf<K extends string>(
  item: SettingDefinitionItem<K> | undefined,
): SettingDefinitionList<K> {
  if (!item || !("items" in item) || item.type !== "list")
    throw new Error("Expected a list of rows");
  return item as SettingDefinitionList<K>;
}

const sourceRows = Effect.fnUntraced(function* (
  selected: LibrarySourceKind,
  account: AccountEntry["Service"] = Option.none(),
) {
  const services = yield* Layer.build(
    Layer.mergeAll(
      Layer.succeed(AccountEntry, AccountEntry.of(account)),
      Layer.mock(LibrarySource)({
        active: selected,
        reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
        kinds: ["file", "web-api"],
        language: Effect.succeed({
          setting: "auto",
          automatic: "en-US",
          effective: "en-US",
        }),
        view: Effect.succeed({
          selected,
          status: { kind: "no-key" },
          actions: {
            syncNow: false,
            stopSync: false,
            replace: null,
            remove: true,
          },
        }),
      }),
    ),
  );
  const { tab } = yield* scopedSettingTab(services);
  const ctx = stubService<SettingTabContext>("SettingTabContext", { tab });
  return librarySourceItems(ctx)
    .filter((group) => shown(group))
    .flatMap((group) => groupRows(group))
    .filter((row) => shown(row))
    .map(({ id }) => id);
});

it.effect(
  "shows one API key row for the online library, in a build with an account and in one without, and none for the library of this computer",
  () =>
    Effect.gen(function* () {
      const account = Option.some({
        changes: Stream.empty,
        activate: () => Effect.void,
      });
      const keyRows = (...args: Parameters<typeof sourceRows>) =>
        Effect.map(
          sourceRows(...args),
          (ids) => ids.filter((id) => id === ONLINE_KEY_ROW_ID).length,
        );
      expect([
        yield* keyRows("web-api", account),
        yield* keyRows("web-api"),
        yield* keyRows("file", account),
        yield* keyRows("file"),
      ]).toEqual([1, 1, 0, 0]);
    }).pipe(Effect.scoped),
);

it.effect("offers the row of unsent changes with each library source", () =>
  Effect.gen(function* () {
    for (const source of ["web-api", "file"] as const) {
      const rows = yield* sourceRows(source);
      expect(rows).toContain("settings_online_unsent");
    }
  }).pipe(Effect.scoped),
);

const GONE: StoredReplicaFolder = {
  id: "removedvault0001",
  holds: "library",
  bytes: 52_400_000,
  changed: DateTime.makeUnsafe("2026-09-03T10:30:00Z"),
};
const EMPTY: StoredReplicaFolder = {
  id: "removedvault0002",
  holds: "library",
  bytes: 0,
  changed: null,
};

const setupOtherData = Effect.fn("setupOtherData")(function* (
  listed: OtherDataView,
  unsent: number | null = 0,
) {
  const data = yield* SubscriptionRef.make<OtherDataView>({ kind: "unread" });
  const read = yield* Deferred.make<void>();
  const calls: string[] = [];
  const remove = Effect.sync(() => {
    calls.push("removeUnsent");
  });
  const library = Layer.succeed(
    UnsentLibrary,
    UnsentLibrary.of({
      changes: Stream.never,
      open: () => Effect.void,
      editAccessRequests: Stream.never,
      otherDataOpen: Stream.never,
      discard: () => Effect.void,
      left: Effect.succeed(unsent === null ? null : { count: unsent, remove }),
    }),
  );
  const services = yield* Layer.build(
    Layer.mock(LibrarySource)({
      active: "file",
      reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
      kinds: ["file", "web-api"],
      otherData: SubscriptionRef.get(data),
      otherDataChanges: SubscriptionRef.changes(data),
      readOtherData: Effect.sync(() => calls.push("readOtherData")).pipe(
        Effect.andThen(SubscriptionRef.set(data, listed)),
        Effect.andThen(Deferred.succeed(read, undefined)),
      ),
      removeOtherData: (id) =>
        Effect.sync(() => {
          calls.push(`removeOtherData:${id}`);
        }),
      removeData: Effect.sync(() => {
        calls.push("removeData");
      }),
    }).pipe(Layer.merge(library)),
  );
  const { tab, ran } = recordingRuns((yield* scopedSettingTab(services)).tab);
  const ctx = stubService<SettingTabContext>("SettingTabContext", {
    tab,
    app: {} as SettingTabContext["app"],
  });
  const page = () => {
    const [group, list] = onlineLibraryDataItems(ctx);
    const row = (id: string) => {
      const found = groupRows(group).find((item) => item.id === id);
      if (!found) throw new Error(`Expected a row: ${id}`);
      return found;
    };
    return { row, list: listOf(list) };
  };
  return { calls, services, page, data, read: Deferred.await(read), ran };
});

const confirmation = () => {
  const labels = vi.spyOn(ButtonComponent.prototype, "setButtonText");
  const clicks = vi.spyOn(ButtonComponent.prototype, "onClick");
  const opened = vi
    .spyOn(ConfirmationModal.prototype, "open")
    .mockImplementation(() => {});
  return {
    press: (label: string) => {
      const index = labels.mock.calls.findLastIndex(([text]) => text === label);
      clicks.mock.calls[index]![0]({} as MouseEvent);
    },
    cancel: () => (opened.mock.instances.at(-1) as ConfirmationModal).close(),
    restore: () => vi.restoreAllMocks(),
  };
};

it.effect(
  "removes a listed folder only after the confirmation, and keeps it when the confirmation is cancelled",
  () =>
    Effect.gen(function* () {
      const { calls, page, services, ran } = yield* setupOtherData({
        kind: "listed",
        scope: "gone-vaults",
        folders: [GONE, EMPTY],
      });
      yield* LibrarySource.use((s) => s.readOtherData).pipe(
        Effect.provideContext(services),
      );
      const dialog = confirmation();
      try {
        page().list.onDelete!(1);
        dialog.cancel();
        yield* ran(1);
        expect(calls).toEqual(["readOtherData"]);

        page().list.onDelete!(0);
        dialog.press(m.modal_online_remove_action());
        yield* ran(2);
        expect(calls).toEqual(["readOtherData", `removeOtherData:${GONE.id}`]);
      } finally {
        dialog.restore();
      }
    }).pipe(Effect.scoped),
);

it.effect.each([
  [0, m.modal_online_remove_action(), ["removeData", "removeUnsent"]],
  [3, m.modal_online_remove_unsent_action(), ["removeData", "removeUnsent"]],
  [null, m.modal_online_remove_action(), ["removeData"]],
] as const)(
  "removes the data of this vault after the question for %s unsent annotations",
  ([unsent, action, removed]) =>
    Effect.gen(function* () {
      const { calls, page, ran } = yield* setupOtherData(
        { kind: "listed", scope: "gone-vaults", folders: [] },
        unsent,
      );
      const dialog = confirmation();
      try {
        const row = page().row("settings_online_data_this") as {
          readonly action: (el: HTMLElement, index: number) => void;
        };
        row.action(document.createElement("div"), 0);
        expect(calls).toEqual([]);
        dialog.press(action);
        yield* ran(1);
        expect(calls).toEqual(removed);
      } finally {
        dialog.restore();
      }
    }).pipe(Effect.scoped),
);
