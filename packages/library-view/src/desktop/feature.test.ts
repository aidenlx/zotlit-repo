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
import type { LibrarySourceKind } from "@zotlit/plugin-services/obsidian/library-source/service.ts";
import type { OnlineLibraryStatus } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { viewOf } from "@zotlit/plugin-services/obsidian/library-source/status.ts";
import { LibrarySource } from "@zotlit/plugin-services/obsidian/library-source/tag.ts";
import type { WebSyncProblem } from "@zotlit/zotero-reads/contract/web-worker-rpc.ts";

import { libraryView } from "./feature.ts";

import { emptyStates } from "#obsidian/library/empty-state.ts";
import { LibraryViewHost } from "#obsidian/library/host-port.ts";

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

describe("the desktop host of the Library View", () => {
  it.effect("gives a sync action where the online library is the source", () =>
    Effect.gen(function* () {
      const { sync } = yield* hostOn("web-api");
      expect(Option.isSome(sync)).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "gives no sync action where the Zotero database on this computer is the source",
    () =>
      Effect.gen(function* () {
        const { sync } = yield* hostOn("file");
        expect(Option.isNone(sync)).toBe(true);
      }).pipe(Effect.scoped),
  );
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
    [
      "the online library offline, before the first sync",
      "web-api",
      beforeFirstSync({ _tag: "network", message: "Offline" }),
      online(m.settings_online_problem_network(), openSettings),
    ],
    [
      "the online library whose first sync was stopped",
      "web-api",
      beforeFirstSync({ _tag: "stopped", message: "Stopped" }),
      online(m.settings_online_problem_stopped(), openSettings),
    ],
  ])("%s", ([, active, status, expected]) =>
    Effect.gen(function* () {
      const { recovery } = yield* hostOn(active, status);
      const shown = yield* Stream.runHead(emptyStates(recovery));
      expect(Option.getOrThrow(shown)).toEqual(expected);
    }).pipe(Effect.scoped),
  );
});
