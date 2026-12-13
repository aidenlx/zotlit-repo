import type {
  ZoteroPrefSnapshot,
  ZoteroProfileInfo,
} from "#core/zotero-pref/service.ts";
import type {
  LibrarySourceKind,
  LibrarySourceView,
  OtherDataView,
} from "#obsidian/library-source/service.ts";
import type {
  OnlineLibraryStatus,
  SyncStop,
} from "#obsidian/library-source/status.ts";
import type { StoredReplicaFolder } from "#obsidian/library-source/stored-replica.ts";
import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
// @vitest-environment happy-dom
import { expect, it } from "@effect/vitest";
import {
  Cause,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Layer,
  PubSub,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";
import { join } from "node:path";
import type {
  SettingDefinitionItem,
  SettingDefinitionList,
  SettingGroupItem,
} from "obsidian";
import { assert, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import {
  ButtonComponent,
  ConfirmationModal,
  DropdownComponent,
  ExtraButtonComponent,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { ObsidianEnv } from "@zotlit/obsidian-kit/obsidian-env.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { UserCancelled } from "@zotlit/plugin-kernel/user-cancel.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type {
  ZoteroReadsApi,
  ZoteroReadsEvent,
  ZoteroReadsState,
} from "@zotlit/zotero-reads/client/service.ts";
import { ZoteroReads } from "@zotlit/zotero-reads/client/service.ts";
import type { ZoteroReadsClient } from "@zotlit/zotero-reads/contract/rpc.ts";
import { DbUnavailable } from "@zotlit/zotero-reads/contract/rpc.ts";
import type { WebSyncStatus } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import {
  databaseFileItem,
  databaseLocationItems,
  refreshReads,
  showsCompanionHint,
} from "./settings-rows.ts";

import { platformDefaults } from "#__fixtures__/platform-settings.ts";
import { failureOf, recordingRuns } from "#__fixtures__/setting-tab-harness.ts";
import { scopedSettingTab } from "#__fixtures__/setting-tab.ts";
import { ZoteroPref } from "#core/zotero-pref/service.ts";
import { LibrarySource } from "#obsidian/library-source/service.ts";
import {
  CREATE_KEY_URL,
  keySecretControl,
  librarySourceItems,
  librarySourceRebuild,
  onlineLibraryDataItems,
  onlineLibraryDataRebuild,
  WEB_API_KEY_CONTROL,
} from "#obsidian/library-source/settings-rows.ts";
import { viewOf } from "#obsidian/library-source/status.ts";
import { formatSyncTime } from "#obsidian/library-source/status.ts";
import {
  PluginSettings,
  SettingsMutationError,
} from "#obsidian/settings/service.ts";

const SNAPSHOT: ZoteroPrefSnapshot = {
  state: "ready",
  prefs: new Map(),
  resolvedProfileDir: "/home/ada/.zotero/abc.default",
  profileDirOverride: null,
  dataDirOverride: null,
  dataDir: "/home/ada/Zotero",
  databasePath: "/home/ada/Zotero/zotero.sqlite",
  sourceId: "source-1",
  acceptedSourceIds: ["source-1"],
  baseAttachmentPath: null,
  httpPort: null,
};

const PROFILES: ZoteroProfileInfo[] = [
  { dir: "/home/ada/.zotero/abc.default", name: "default", isDefault: true },
  { dir: "/home/ada/.zotero/xyz.thesis", name: "thesis", isDefault: false },
];

const READS: ZoteroReadsState = {
  state: "ready",
  error: null,
  moved: false,
  dbFileMissing: false,
  activeReadMode: "copy",
};

const setup = Effect.fn("setup")(function* (
  refresh: ZoteroReads["Service"]["refresh"] = Effect.void,
  update: PluginSettings["Service"]["update"] = () =>
    Effect.succeed(platformDefaults),
) {
  const pref = yield* SubscriptionRef.make(SNAPSHOT);
  const reads = yield* SubscriptionRef.make(READS);
  const companion = { installed: false };
  const events = yield* PubSub.unbounded<ZoteroReadsEvent>({ replay: 1 });
  const writes: string[] = [];
  const write = (
    field: "profileDirOverride" | "dataDirOverride",
    dir: string | null,
  ) =>
    Effect.sync(() => writes.push(`${field}=${dir}`)).pipe(
      Effect.andThen(
        SubscriptionRef.update(pref, (current) => ({
          ...current,
          [field]: dir,
        })),
      ),
    );
  const services = yield* Layer.build(
    Layer.mergeAll(
      testNotifier().layer,
      Layer.mock(ZoteroPref, {
        current: SubscriptionRef.get(pref),
        changes: SubscriptionRef.changes(pref),
        listProfiles: Effect.succeed(PROFILES),
        setProfileDir: (dir) => write("profileDirOverride", dir),
        setDataDir: (dir) => write("dataDirOverride", dir),
        companionInstalled: Effect.sync(() => companion.installed),
      }),
      Layer.mock(ZoteroReads, {
        reads: stubService<ZoteroReadsApi>("ZoteroReadsApi", {}),
        current: SubscriptionRef.get(reads),
        changes: SubscriptionRef.changes(reads),
        refresh,
        events: Stream.fromPubSub(events),
      }),
      Layer.mock(PluginSettings, {
        current: Effect.succeed(platformDefaults),
        changes: Stream.empty,
        update,
      }),
    ),
  );
  const { tab: scoped, painted } = yield* scopedSettingTab(services);
  const { tab, runs, ran } = recordingRuns(scoped);
  const ctx = stubService<SettingTabContext>("SettingTabContext", { tab });
  return { ctx, pref, reads, companion, events, writes, runs, ran, painted };
});

const descText = (desc: string | DocumentFragment) =>
  typeof desc === "string" ? desc : desc.textContent;

function groupRows<K extends string>(
  item: SettingDefinitionItem<K> | undefined,
): SettingGroupItem<K>[] {
  if (!item || !("items" in item) || item.type === "page")
    throw new Error("Expected a group of rows");
  return item.items ?? [];
}

function listOf<K extends string>(
  item: SettingDefinitionItem<K> | undefined,
): SettingDefinitionList<K> {
  if (!item || !("items" in item) || item.type !== "list")
    throw new Error("Expected a list of rows");
  return item as SettingDefinitionList<K>;
}

const render = Effect.fnUntraced(function* (
  ctx: SettingTabContext,
  id: string,
) {
  const row = [databaseFileItem(ctx), ...databaseLocationItems(ctx)].find(
    (item) => item.id === id,
  );
  assert(row, `Expected a render row: ${id}`);
  const setting = renderRow(row);
  yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
  const dropdown = setting.components.find(
    (control) => control instanceof DropdownComponent,
  );
  const button = setting.components.find(
    (control) => control instanceof ExtraButtonComponent,
  );
  return {
    dropdown,
    button,
    text: () => descText(setting.desc),
  };
});

it.effect(
  "lists the profiles and writes a chosen profile folder through ZoteroPref",
  () =>
    Effect.gen(function* () {
      const { ctx, pref, writes, ran, painted } = yield* setup();
      const row = yield* render(ctx, "settings_db_profile_dir");

      yield* painted(() => {
        expect(row.dropdown?.options.map((option) => option.value)).toEqual([
          "",
          ...PROFILES.map((profile) => profile.dir),
          "\0browse",
        ]);
        expect(row.text()).toContain(
          join("/home/ada/.zotero/abc.default", "prefs.js"),
        );
      });

      row.dropdown!.choose(PROFILES[1]!.dir);
      yield* ran(1);
      expect(writes).toEqual([`profileDirOverride=${PROFILES[1]!.dir}`]);

      yield* SubscriptionRef.update(pref, (current) => ({
        ...current,
        state: "loading" as const,
        prefs: new Map(),
      }));
      yield* painted(() =>
        expect(row.text()).toContain(m.settings_db_status_loading()),
      );
    }),
);

it.effect(
  "keeps the profile the user chose over a snapshot queued before the choice",
  () =>
    Effect.gen(function* () {
      let current = SNAPSHOT;
      const changes = yield* Queue.unbounded<ZoteroPrefSnapshot>();
      const publish = (next: ZoteroPrefSnapshot) => {
        current = next;
        Queue.offerUnsafe(changes, next);
      };
      publish(SNAPSHOT);
      const services = yield* Layer.build(
        Layer.mock(ZoteroPref, {
          current: Effect.sync(() => current),
          changes: Stream.fromQueue(changes),
          listProfiles: Effect.succeed(PROFILES),
          setProfileDir: (dir) =>
            Effect.sync(() => publish({ ...current, profileDirOverride: dir })),
        }),
      );
      const { tab, painted } = yield* scopedSettingTab(services);
      const ctx = stubService<SettingTabContext>("SettingTabContext", { tab });
      const row = yield* render(ctx, "settings_db_profile_dir");

      publish({
        ...current,
        prefs: new Map(),
        profileDirOverride: PROFILES[0]!.dir,
      });
      row.dropdown!.choose(PROFILES[1]!.dir);
      yield* painted((paints) => expect(paints).toBe(2));

      expect(row.dropdown?.getValue()).toBe(PROFILES[1]!.dir);
    }),
);

it.effect(
  "writes the data folder override and follows the resolved data folder",
  () =>
    Effect.gen(function* () {
      const { ctx, pref, writes, ran, painted } = yield* setup();
      const row = yield* render(ctx, "settings_db_data_dir");
      yield* painted(() => expect(row.text()).toContain("/home/ada/Zotero"));

      yield* SubscriptionRef.update(pref, (current) => ({
        ...current,
        dataDirOverride: "/mnt/library",
        dataDir: "/mnt/library",
      }));
      yield* painted(() => {
        expect(row.text()).toContain("/mnt/library");
        expect(row.dropdown?.getValue()).toBe("/mnt/library");
      });

      row.dropdown!.choose("");
      yield* ran(1);
      expect(writes).toEqual(["dataDirOverride=null"]);
    }),
);

it.effect("echoes the profile, data folder and Source ID as they move", () =>
  Effect.gen(function* () {
    const { ctx, pref, painted } = yield* setup();
    const row = yield* render(ctx, "settings_db_source_id");
    yield* painted(() => expect(row.text()).toContain("source-1"));

    yield* SubscriptionRef.update(pref, (current) => ({
      ...current,
      prefs: new Map(),
      sourceId: "source-2",
    }));
    yield* painted(() => expect(row.text()).toContain("source-2"));
  }),
);

it.effect("names the read mode again after the reads change", () =>
  Effect.gen(function* () {
    const { ctx, reads, events, painted } = yield* setup();
    const row = yield* render(ctx, "settings_db_read_mode");
    const named = (mode: () => string) =>
      m.settings_db_active_read_mode({ mode: mode() });
    expect(row.text()).toContain(named(m.settings_db_read_mode_copy));

    yield* SubscriptionRef.update(reads, (current) => ({
      ...current,
      activeReadMode: "reflink" as const,
    }));
    yield* PubSub.publish(events, { _tag: "changed" });
    yield* painted(() =>
      expect(row.text()).toContain(named(m.settings_db_read_mode_reflink)),
    );
  }),
);

it("guides to the Companion only for Immutable Source without a Companion", () => {
  expect(showsCompanionHint("immutable", false)).toBe(true);
  expect(showsCompanionHint("immutable", true)).toBe(false);
  expect(showsCompanionHint("reflink", false)).toBe(false);
  expect(showsCompanionHint("copy", false)).toBe(false);
  expect(showsCompanionHint(null, false)).toBe(false);
});

it.effect("shows the Companion guidance while Immutable Source reads", () =>
  Effect.gen(function* () {
    const { ctx, reads, companion, events, painted } = yield* setup();
    const row = yield* render(ctx, "settings_db_read_mode");
    const hint = m.settings_db_read_mode_companion_hint();
    expect(row.text()).not.toContain(hint);

    yield* SubscriptionRef.update(reads, (current) => ({
      ...current,
      activeReadMode: "immutable" as const,
    }));
    yield* PubSub.publish(events, { _tag: "changed" });
    yield* painted(() => expect(row.text()).toContain(hint));

    companion.installed = true;
    yield* PubSub.publish(events, { _tag: "changed" });
    yield* painted(() => expect(row.text()).not.toContain(hint));
  }),
);

const countedRefresh = (outcome: ZoteroReads["Service"]["refresh"]) => {
  let runs = 0;
  return {
    refresh: Effect.suspend(() => {
      runs += 1;
      return outcome;
    }),
    runs: () => runs,
  };
};

it.effect("refreshes the reads from the database row", () =>
  Effect.gen(function* () {
    const refresh = countedRefresh(Effect.void);
    const { ctx, ran, painted } = yield* setup(refresh.refresh);
    const row = yield* render(ctx, "settings_db_file");
    yield* painted(() =>
      expect(row.text()).toContain("/home/ada/Zotero/zotero.sqlite"),
    );

    row.button!.click();
    yield* ran(1);
    expect(refresh.runs()).toBe(1);
  }),
);

it.effect("fails the read mode save under its label", () =>
  Effect.gen(function* () {
    const patches: unknown[] = [];
    const failure = SettingsMutationError.make({
      message: "Settings are read-only",
      cause: null,
    });
    const { ctx, runs, ran } = yield* setup(Effect.void, (patch) =>
      Effect.sync(() => patches.push(patch)).pipe(
        Effect.andThen(Effect.fail(failure)),
      ),
    );
    const row = yield* render(ctx, "settings_db_read_mode");

    row.dropdown!.choose("immutable");
    yield* ran(1);
    expect(patches).toEqual([{ "zotero.read-mode": "immutable" }]);
    expect(runs.map((run) => [failureOf(run), run.label])).toEqual([
      [failure, m.settings_failed_save()],
    ]);
  }),
);

it.effect("runs one refresh when the refresh fails", () =>
  Effect.gen(function* () {
    const refresh = countedRefresh(
      Effect.fail(DbUnavailable.make({ message: "zotero.sqlite is locked" })),
    );
    const { ctx, ran, painted } = yield* setup(refresh.refresh);
    const row = yield* render(ctx, "settings_db_file");
    yield* painted(() =>
      expect(row.text()).toContain("/home/ada/Zotero/zotero.sqlite"),
    );

    row.button!.click();
    yield* ran(1);
    expect(refresh.runs()).toBe(1);
  }),
);

const refreshExit = <E>(refresh: Effect.Effect<void, E>) =>
  refreshReads(refresh).pipe(Effect.provide(testNotifier().layer), Effect.exit);

it.effect("fails a refresh with the database's error", () =>
  Effect.gen(function* () {
    const failure = DbUnavailable.make({ message: "zotero.sqlite is locked" });
    const exit = yield* refreshExit(Effect.fail(failure));
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(failure);
  }),
);

it.effect("ends a done refresh with no failure", () =>
  Effect.gen(function* () {
    const refreshExitResult = yield* refreshExit(Effect.void);
    expect(Exit.isSuccess(refreshExitResult)).toBe(true);
  }),
);

const ONLINE_SYNCING: WebSyncStatus = {
  state: "loading",
  syncing: true,
  syncId: 1,
  waitingForReaders: false,
  problem: null,
  progress: { phase: "download", done: 100, total: 2500 },
  zoteroLocale: "en-US",
  unconsentedUserID: null,
  libraries: [],
};

const setupSource = Effect.fn("setupSource")(function* (
  active: LibrarySourceKind,
) {
  const view = yield* SubscriptionRef.make<LibrarySourceView>({
    selected: active,
    status: active === "file" ? { kind: "file-source" } : { kind: "no-key" },
    actions: { syncNow: false, stopSync: false, replace: null, remove: true },
  });
  const show = (
    status: OnlineLibraryStatus,
    actions: LibrarySourceView["actions"] = {
      syncNow: true,
      stopSync: false,
      replace: null,
      remove: true,
    },
  ) =>
    SubscriptionRef.update(view, (before) => ({ ...before, status, actions }));
  const calls: string[] = [];
  let userStopsSync = false;
  let keySecret: string | null = null;
  const services = yield* Layer.build(
    Layer.mergeAll(
      Layer.mock(LibrarySource)({
        active,
        reads: stubService<ZoteroReadsClient>("LibrarySource.reads", {}),
        kinds: ["file", "web-api"],
        view: SubscriptionRef.get(view),
        viewChanges: SubscriptionRef.changes(view),
        select: (kind) =>
          Effect.andThen(
            Effect.sync(() => calls.push(`select:${kind}`)),
            SubscriptionRef.update(view, (before) => ({
              ...before,
              selected: kind,
            })),
          ),
        keySecret: Effect.sync(() => keySecret),
        selectKeySecret: (name) =>
          Effect.sync(() => {
            keySecret = name;
            calls.push(`selectKeySecret:${name}`);
          }),
        syncNow: Effect.suspend(() => {
          calls.push("syncNow");
          return userStopsSync
            ? Effect.fail(UserCancelled.make())
            : Effect.void;
        }),
        stopSync: Effect.sync(() => {
          calls.push("stopSync");
        }),
        reload: Effect.sync(() => {
          calls.push("reload");
        }),
        language: Effect.succeed({
          setting: "auto",
          automatic: "en-GB",
          effective: "en-GB",
        }),
      }),
      Layer.succeed(
        ObsidianEnv,
        stubService<ObsidianEnv["Service"]>("ObsidianEnv", {
          language: "en",
        }),
      ),
    ),
  );
  const { tab: scoped, painted } = yield* scopedSettingTab(services);
  const { tab, runs, ran } = recordingRuns(scoped);
  const ctx = stubService<SettingTabContext>("SettingTabContext", {
    tab,
    app: {} as SettingTabContext["app"],
  });
  const [group] = librarySourceItems(ctx);
  const row = (id: string) => {
    const found = groupRows(group).find((item) => item.id === id);
    if (!found) throw new Error(`Expected a row: ${id}`);
    return found;
  };
  const visible = (id: string) => {
    const shown = row(id).visible;
    return typeof shown === "function" ? shown() : shown !== false;
  };
  const render = (id: string) =>
    Effect.gen(function* () {
      const setting = renderRow(row(id));
      yield* Effect.addFinalizer(() => Effect.sync(() => setting.cleanup?.()));
      return {
        setting,
        text: () => descText(setting.desc) ?? "",
      };
    });
  return {
    show,
    calls,
    row,
    visible,
    render,
    services,
    runs,
    ran,
    painted,
    stopSyncs: () => {
      userStopsSync = true;
    },
  };
});

it.effect(
  "offers the two library sources and asks for a reload after a change",
  () =>
    Effect.gen(function* () {
      const { calls, render, visible, ran } = yield* setupSource("file");
      const { setting } = yield* render("settings_library_source");
      const dropdown = setting.components.find(
        (component) => component instanceof DropdownComponent,
      )!;
      expect(dropdown.options).toEqual([
        { value: "file", label: m.settings_library_source_file() },
        { value: "web-api", label: m.settings_library_source_web_api() },
      ]);
      expect(dropdown.getValue()).toBe("file");
      expect(visible("settings_library_source_reload")).toBe(false);
      expect(visible("settings_online_key")).toBe(false);

      dropdown.choose("web-api");
      yield* ran(1);
      expect(calls).toEqual(["select:web-api"]);
      expect(visible("settings_library_source_reload")).toBe(true);
      expect(visible("settings_online_key")).toBe(true);
      expect(visible("settings_online_language")).toBe(true);
      expect(visible("settings_online_status")).toBe(false);

      const reload = yield* render("settings_library_source_reload");
      (
        reload.setting.components.find(
          (component) => component instanceof ButtonComponent,
        ) as ButtonComponent
      ).click();
      yield* ran(2);
      expect(calls).toEqual(["select:web-api", "reload"]);
    }).pipe(Effect.scoped),
);

it.effect(
  "binds the key row to a secret of Obsidian's keychain, and keeps only the secret's name through the library source",
  () =>
    Effect.gen(function* () {
      const { calls, row, services } = yield* setupSource("web-api");
      const key = row("settings_online_key") as {
        readonly control?: unknown;
        readonly desc?: DocumentFragment;
      };
      expect(key.control).toEqual({
        type: "secret",
        key: WEB_API_KEY_CONTROL,
      });
      expect(key.desc?.textContent).toContain(m.settings_online_key_create());
      expect(key.desc?.querySelector("a")?.getAttribute("href")).toBe(
        CREATE_KEY_URL,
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

it.effect(
  "redraws the settings when the online library returns to no key, so the key row shows the cleared secret at once",
  () =>
    Effect.gen(function* () {
      const { show, services } = yield* setupSource("web-api");
      const rebuilds = yield* Queue.unbounded<string>();
      yield* (yield* librarySourceRebuild.pipe(
        Effect.provideContext(services),
      )).pipe(
        Stream.runForEach((signal) => Queue.offer(rebuilds, signal)),
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* show({
        kind: "running",
        sync: {
          ...ONLINE_SYNCING,
          syncing: false,
          progress: null,
          state: "ready",
        },
        account: "ada",
        serverSchemaVersion: null,
      });
      const item = yield* Queue.take(rebuilds);
      expect(item).toBe("web-api:false:false");
      yield* show({ kind: "no-key" });
      const noKeyRebuild = yield* Queue.take(rebuilds);
      expect(noKeyRebuild).toBe("web-api:false:true");
      const size = yield* Queue.size(rebuilds);
      expect(size).toBe(0);
    }).pipe(Effect.scoped),
);

it.effect("names the account that Zotero accepted for the key", () =>
  Effect.gen(function* () {
    const { render, show, painted } = yield* setupSource("web-api");
    const { text } = yield* render("settings_online_status");
    yield* show({
      kind: "running",
      sync: {
        ...ONLINE_SYNCING,
        syncing: false,
        progress: null,
        state: "ready",
      },
      account: "ada",
      serverSchemaVersion: null,
    });
    yield* painted(() =>
      expect(text()).toContain(
        m.settings_online_key_accepted({ username: "ada" }),
      ),
    );
  }).pipe(Effect.scoped),
);

it.effect("shows the state of the online library and syncs on Sync now", () =>
  Effect.gen(function* () {
    const { calls, render, show, visible, ran, painted } =
      yield* setupSource("web-api");
    expect(visible("settings_online_status")).toBe(true);
    expect(visible("settings_online_replace")).toBe(false);
    const { setting, text } = yield* render("settings_online_status");
    yield* painted(() =>
      expect(text()).toBe(m.settings_online_status_no_key()),
    );

    yield* show({
      kind: "running",
      sync: ONLINE_SYNCING,
      account: null,
      serverSchemaVersion: null,
    });
    yield* painted(() =>
      expect(text()).toBe(
        m.settings_online_status_downloading({ done: 100, total: 2500 }),
      ),
    );

    yield* show({
      kind: "pack",
      refusal: { kind: "pack-outdated" },
    });
    yield* painted(() =>
      expect(text()).toBe(m.settings_resource_pack_status_pack_outdated()),
    );

    (
      setting.components.find(
        (component) => component instanceof ButtonComponent,
      ) as ButtonComponent
    ).click();
    yield* ran(1);
    expect(calls).toEqual(["syncNow"]);

    const accountChanged: OnlineLibraryStatus = {
      kind: "running",
      sync: {
        ...ONLINE_SYNCING,
        syncing: false,
        progress: null,
        state: "degraded",
        problem: {
          _tag: "account-changed",
          message: "",
          consentedUserID: 1,
          storedUserID: 1,
          keyUserID: 2,
        },
      },
      account: null,
      serverSchemaVersion: null,
    };
    yield* show(accountChanged);
    expect(visible("settings_online_replace")).toBe(false);
    yield* show(accountChanged, {
      syncNow: true,
      stopSync: false,
      replace: 2,
      remove: true,
    });
    expect(visible("settings_online_replace")).toBe(true);
  }).pipe(Effect.scoped),
);

it.effect("reports no failure for a Sync now that the user stopped", () =>
  Effect.gen(function* () {
    const { render, show, runs, ran, stopSyncs } =
      yield* setupSource("web-api");
    yield* show({
      kind: "running",
      sync: { ...ONLINE_SYNCING, syncing: false, progress: null },
      account: null,
      serverSchemaVersion: null,
    });
    const { setting } = yield* render("settings_online_status");
    stopSyncs();
    (
      setting.components.find(
        (component) => component instanceof ButtonComponent,
      ) as ButtonComponent
    ).click();
    yield* ran(1);
    expect(runs.map((run) => run.exit._tag)).toEqual(["Success"]);
  }).pipe(Effect.scoped),
);

it.effect(
  "offers Stop sync in place of Sync now while the download runs, and stops the sync on a press",
  () =>
    Effect.gen(function* () {
      const { calls, render, show, ran, painted } =
        yield* setupSource("web-api");
      const downloading: OnlineLibraryStatus = {
        kind: "running",
        sync: ONLINE_SYNCING,
        account: null,
        serverSchemaVersion: null,
      };
      const actionsAfter = (stop: SyncStop | null) =>
        viewOf({
          selected: "web-api",
          status: downloading,
          replace: null,
          removal: false,
          stop,
        }).actions;
      const { setting, text } = yield* render("settings_online_status");
      const button = () =>
        setting.components.find(
          (component) => component instanceof ButtonComponent,
        ) as ButtonComponent;

      yield* show(downloading, actionsAfter(null));
      yield* painted(() =>
        expect(text()).toBe(
          m.settings_online_status_downloading({ done: 100, total: 2500 }),
        ),
      );
      expect(button().text).toBe(m.settings_online_stop_sync());
      button().click();
      yield* ran(1);
      expect(calls).toEqual(["stopSync"]);

      yield* show(downloading, actionsAfter({ syncId: 1, state: "requested" }));
      yield* painted(() =>
        expect(button().text).toBe(m.settings_online_sync_now()),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "lists Automatic with the resolved language, then each language of Zotero by name",
  () =>
    Effect.gen(function* () {
      const { row } = yield* setupSource("web-api");
      const language = row("settings_online_language") as {
        readonly control?: unknown;
      };
      expect(language.control).toMatchObject({
        type: "dropdown",
        key: "zotero.language",
      });
      const options = (
        language.control as { readonly options: Record<string, string> }
      ).options;
      expect(options["auto"]).toBe(
        m.settings_online_language_automatic({
          language: "British English",
        }),
      );
      expect(options["de"]).toBe("German");
      expect(options["en-US"]).toBe("American English");
    }).pipe(Effect.scoped),
);

const unitText = (size: number, unit: string) =>
  new Intl.NumberFormat(undefined, {
    style: "unit",
    unit,
    maximumFractionDigits: 1,
  }).format(size);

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
) {
  const data = yield* SubscriptionRef.make<OtherDataView>({ kind: "unread" });
  const read = yield* Deferred.make<void>();
  const calls: string[] = [];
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
    }),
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
  const titles = vi.spyOn(ConfirmationModal.prototype, "setTitle");
  const opened = vi
    .spyOn(ConfirmationModal.prototype, "open")
    .mockImplementation(() => {});
  return {
    title: () => titles.mock.calls.at(-1)?.[0],
    content: () =>
      (opened.mock.instances.at(-1) as ConfirmationModal | undefined)?.contentEl
        .textContent,
    press: (label: string) => {
      const index = labels.mock.calls.findLastIndex(([text]) => text === label);
      clicks.mock.calls[index]![0]({} as MouseEvent);
    },
    cancel: () => (opened.mock.instances.at(-1) as ConfirmationModal).close(),
    restore: () => vi.restoreAllMocks(),
  };
};

const descOf = (item: { readonly desc?: unknown }) =>
  item.desc instanceof DocumentFragment
    ? item.desc.textContent
    : (item.desc as string | undefined);

it.effect(
  "reads the data of vaults that Obsidian no longer knows when the page shows, and lists each folder with its size and last change",
  () =>
    Effect.gen(function* () {
      const { calls, page, read } = yield* setupOtherData({
        kind: "listed",
        scope: "gone-vaults",
        folders: [GONE, EMPTY],
      });
      expect(page().list.items).toEqual([]);
      expect(page().list.emptyState).toBe(
        m.settings_online_data_others_reading(),
      );

      const shown = renderRow(page().row("settings_online_data_others"));
      yield* read;
      expect(calls).toEqual(["readOtherData"]);
      shown.cleanup?.();

      const { row, list } = page();
      expect(descOf(row("settings_online_data_others"))).toBe(
        m.settings_online_data_others_gone_desc(),
      );
      expect(
        (list.items ?? []).map((item) => [item.name, descOf(item)]),
      ).toEqual([
        [
          GONE.id,
          m.settings_online_data_folder_desc({
            size: unitText(52.4, "megabyte"),
            changed: formatSyncTime(toInstant(GONE.changed!)),
          }),
        ],
        [EMPTY.id, unitText(0, "kilobyte")],
      ]);
    }).pipe(Effect.scoped),
);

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
        expect(dialog.title()).toBe(
          m.modal_online_data_remove_title({ id: EMPTY.id }),
        );
        dialog.cancel();
        yield* ran(1);
        expect(calls).toEqual(["readOtherData"]);

        page().list.onDelete!(0);
        expect(dialog.content()).toBe(
          m.modal_online_data_remove_gone_content(),
        );
        dialog.press(m.modal_online_remove_action());
        yield* ran(2);
        expect(calls).toEqual(["readOtherData", `removeOtherData:${GONE.id}`]);
      } finally {
        dialog.restore();
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "warns on the Mobile path that another vault on the device may use a folder and then downloads its online library again",
  () =>
    Effect.gen(function* () {
      const { page, services } = yield* setupOtherData({
        kind: "listed",
        scope: "other-folders",
        folders: [GONE],
      });
      yield* LibrarySource.use((s) => s.readOtherData).pipe(
        Effect.provideContext(services),
      );
      expect(descOf(page().row("settings_online_data_others"))).toBe(
        m.settings_online_data_others_shared_desc(),
      );
      const dialog = confirmation();
      try {
        page().list.onDelete!(0);
        expect(dialog.content()).toBe(
          m.modal_online_data_remove_shared_content(),
        );
      } finally {
        dialog.restore();
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "names the reason when the data of other vaults cannot be read, and offers no folder",
  () =>
    Effect.gen(function* () {
      const reason = "ZotLit could not read the vault list of Obsidian";
      const { page, services } = yield* setupOtherData({
        kind: "unreadable",
        message: reason,
      });
      yield* LibrarySource.use((s) => s.readOtherData).pipe(
        Effect.provideContext(services),
      );
      expect(descOf(page().row("settings_online_data_others"))).toContain(
        reason,
      );
      expect(page().list.items).toEqual([]);
    }).pipe(Effect.scoped),
);

it.effect(
  "removes the data of this vault through the same confirmation and action as Remove online library data",
  () =>
    Effect.gen(function* () {
      const { calls, page, ran } = yield* setupOtherData({
        kind: "listed",
        scope: "gone-vaults",
        folders: [],
      });
      const dialog = confirmation();
      try {
        const row = page().row("settings_online_data_this") as {
          readonly desc?: unknown;
          readonly action: (el: HTMLElement, index: number) => void;
        };
        expect(descOf(row)).toBe(m.settings_online_remove_desc());
        row.action(document.createElement("div"), 0);
        expect(dialog.title()).toBe(m.modal_online_remove_title());
        expect(dialog.content()).toBe(m.modal_online_remove_content());
        dialog.press(m.modal_online_remove_action());
        yield* ran(1);
        expect(calls).toEqual(["removeData"]);
      } finally {
        dialog.restore();
      }
    }).pipe(Effect.scoped),
);

it.effect("redraws the page when the list of other folders changes", () =>
  Effect.gen(function* () {
    const { services, data } = yield* setupOtherData({ kind: "unread" });
    const rebuilds = yield* Queue.unbounded<string>();
    yield* (yield* onlineLibraryDataRebuild.pipe(
      Effect.provideContext(services),
    )).pipe(
      Stream.runForEach((signal) => Queue.offer(rebuilds, signal)),
      Effect.forkScoped({ startImmediately: true }),
    );
    const listed: OtherDataView = {
      kind: "listed",
      scope: "gone-vaults",
      folders: [GONE],
    };
    yield* SubscriptionRef.set(data, listed);
    yield* SubscriptionRef.set(data, { ...listed });
    yield* SubscriptionRef.set(data, { kind: "unread" });
    yield* Queue.take(rebuilds);
    const item = yield* Queue.take(rebuilds);
    expect(item).toBe("unread");
  }).pipe(Effect.scoped),
);
