import type { EmptyState } from "#obsidian/library/empty-state.ts";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Stream } from "effect";
import type { App } from "obsidian";
import { describe } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { testPluginHost } from "@zotlit/obsidian-kit/__fixtures__/plugin-host.ts";
import type { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import type { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import type { Settings } from "@zotlit/plugin-services/core/settings/schema.ts";
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { viewOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { WebSyncProblem } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import { libraryView } from "./feature.ts";

import { releaseApp, releaseOf } from "#__fixtures__/release.ts";
import { emptyStates } from "#obsidian/library/empty-state.ts";
import { LibraryViewHost } from "#obsidian/library/host-port.ts";
import { Release } from "#obsidian/release/service.ts";

const group = libraryView.services.find(({ provides }) =>
  provides.includes(LibraryViewHost),
);
if (!group) throw new Error("No service group gives LibraryViewHost");

const hostOn = (
  active: LibrarySourceKind,
  status: OnlineLibraryStatus = active === "file"
    ? { kind: "file-source" }
    : { kind: "no-key" },
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      (
        group.layer as Layer.Layer<
          LibraryViewHost,
          never,
          PluginHost | LibrarySource | Notifier
        >
      ).pipe(
        Layer.provide([
          testPluginHost({
            app: stubService<App>("App", {}),
            manifest: { id: "zotlit" },
          }).layer,
          testNotifier().layer,
          Layer.succeed(
            LibrarySource,
            stubService<LibrarySource["Service"]>("LibrarySource", {
              active,
              stopSync: Effect.void,
              viewChanges: Stream.concat(
                Stream.succeed(
                  viewOf({
                    selected: active,
                    status,
                    replace: null,
                    removal: false,
                  }),
                ),
                Stream.never,
              ),
            }),
          ),
        ]),
      ),
    );
    return Context.get(context, LibraryViewHost);
  });

const beforeFirstSync = (
  problem: WebSyncProblem,
  syncing = false,
): OnlineLibraryStatus => ({
  kind: "running",
  sync: {
    state: "ready",
    syncing,
    syncId: null,
    waitingForReaders: false,
    problem,
    progress: null,
    zoteroLocale: "en-US",
    unconsentedUserID: null,
    libraries: [],
    groupVersions: {},
  },
  account: null,
  serverSchemaVersion: null,
});

const openSettings = {
  kind: "open-settings",
  label: m.welcome_action_open_settings(),
} as const;
const checkKey = {
  kind: "open-key",
  label: m.library_view_sync_check_key(),
} as const;
const online = (body: string, action: EmptyState["action"]): EmptyState => ({
  title: m.library_view_online_unavailable(),
  body,
  action,
  more: [],
});

describe("the empty state of the Library View on desktop, where the library source does not read", () => {
  it.effect.each<[string, LibrarySourceKind, OnlineLibraryStatus, EmptyState]>([
    [
      "Zotero on this computer, with no data folder found",
      "file",
      { kind: "file-source" },
      {
        title: m.library_view_not_found(),
        body: m.library_view_not_found_body(),
        action: { kind: "locate-zotero", label: m.library_view_locate() },
        more: [openSettings],
      },
    ],
    [
      "the online library before the sign-in to the ZotLit account",
      "web-api",
      { kind: "no-key", signIn: true },
      {
        title: m.library_view_online_sign_in(),
        body: m.settings_online_status_sign_in(),
        action: openSettings,
        more: [],
      },
    ],
    [
      "the online library with no key",
      "web-api",
      { kind: "no-key" },
      {
        title: m.library_view_online_no_key(),
        body: m.library_view_online_no_key_body(),
        action: { kind: "open-key", label: m.library_view_sync_add_key() },
        more: [],
      },
    ],
    [
      "the online library that this device keeps, with the chosen key empty",
      "web-api",
      { kind: "no-key", hidden: true },
      {
        title: m.library_view_online_no_key(),
        body: m.settings_online_status_hidden_key(),
        action: { kind: "open-key", label: m.library_view_sync_add_key() },
        more: [],
      },
    ],
    [
      "the online library with a key that Zotero refuses, before the first sync",
      "web-api",
      beforeFirstSync({ _tag: "key-invalid", message: "Forbidden" }),
      online(m.settings_online_problem_key_invalid(), checkKey),
    ],
    [
      "the online library with a key that cannot read the library, before the first sync",
      "web-api",
      beforeFirstSync({ _tag: "no-access", message: "Forbidden" }),
      online(m.settings_online_problem_no_access(), checkKey),
    ],
    [
      "the online library syncing with a new key after a key that could not read the library",
      "web-api",
      beforeFirstSync({ _tag: "no-access", message: "Forbidden" }, true),
      online(m.settings_online_status_syncing(), openSettings),
    ],
  ])("%s", ([, active, status, expected]) =>
    Effect.gen(function* () {
      const { recovery } = yield* hostOn(active, status);
      const shown = yield* Stream.runHead(emptyStates(recovery));
      expect(Option.getOrThrow(shown)).toEqual(expected);
    }).pipe(Effect.scoped),
  );

  it.effect("the online library offline, before the first sync", () =>
    Effect.gen(function* () {
      const { recovery } = yield* hostOn(
        "web-api",
        beforeFirstSync({ _tag: "network", message: "Offline" }),
      );
      const shown = yield* Stream.runHead(emptyStates(recovery));
      expect(Option.getOrThrow(shown).action.kind).toBe("open-settings");
    }).pipe(Effect.scoped),
  );
});

const releaseGroup = libraryView.services.find(({ provides }) =>
  provides.includes(Release),
);
if (!releaseGroup) throw new Error("No service group gives Release");

it.effect(
  "keeps the recorded version of the running build when the synced manifest names an older one",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const state = {
          "release.previous-version": "2.3.0",
          "release.migration-pending": false,
          "release.notices-enabled": true,
          "release.update-pending": false,
        } as Partial<Settings>;
        const vault = releaseApp([]);
        const fixture = yield* releaseOf({
          app: vault.app,
          layoutReady: () => vault.layoutReady(),
          current: () => state as Settings,
          origin: "current",
          update: (patch) => Object.assign(state, patch),
          release: releaseGroup.layer as never,
          host: testPluginHost({
            app: vault.app,
            version: "2.3.0",
            manifest: { id: "zotlit", version: "2.2.6" },
          }).layer,
        });
        vault.layoutReady();
        yield* fixture.release.checked;
        expect(state["release.previous-version"]).toBe("2.3.0");
        expect(fixture.update).not.toHaveBeenCalled();
      }),
    ),
);
