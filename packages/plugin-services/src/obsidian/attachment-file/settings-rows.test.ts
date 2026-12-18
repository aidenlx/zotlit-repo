import type {
  FileSyncSource,
  FileSyncSourceId,
} from "#core/attachment-file/file-sync.ts";
// @vitest-environment happy-dom
import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
import { describe, expect, it } from "@effect/vitest";
import { Context, Deferred, Effect, Option, Stream } from "effect";
import type { App, PluginManifest } from "obsidian";
import { vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import {
  ButtonComponent,
  ConfirmationModal,
  DropdownComponent,
  renderRow,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { dataSize } from "@zotlit/shared/storage-usage";

import type { FileSyncShape } from "./file-sync.ts";
import { FileSync } from "./file-sync.ts";
import {
  attachmentSpaceItems,
  clearedNotice,
  clearUnkeptFiles,
  fileSyncItems,
  spaceWords,
  webDavAddressWarning,
} from "./settings-rows.ts";
import type { AttachmentSpaceShape } from "./space.ts";
import { AttachmentSpace } from "./space.ts";
import type { WebDavAccountShape } from "./webdav-account.ts";
import { WebDavAccount } from "./webdav-account.ts";

import { testSettingTab } from "#__fixtures__/setting-tab.ts";
import { StoreFailed } from "#worker/attachment-file/store.ts";

const securityError = StoreFailed.make({
  message: "SecurityError: refused",
  errorName: "SecurityError",
});
const otherError = StoreFailed.make({ message: "The Worker failed" });

describe("the words of the space in use", () => {
  it("names kept and not kept space and the limit in the units of the settings", () => {
    expect(
      spaceWords(
        { kind: "read", usage: { kept: 1.2e9, notKept: 340e6 } },
        2e9,
        false,
      ),
    ).toEqual({
      text: m.settings_attachment_space_usage({
        kept: dataSize(1.2e9),
        notKept: dataSize(340e6),
        limit: dataSize(2e9),
      }),
      warning: false,
    });
  });

  it.each([
    [securityError, true, m.notice_open_mobile_update_webview()],
    [securityError, false, m.settings_attachment_space_unavailable()],
    [otherError, true, m.settings_attachment_space_unavailable()],
  ] as const)(
    "says that a failed store is not available, with the WebView advice only on Android (%#)",
    (failure, android, text) => {
      expect(
        spaceWords({ kind: "unavailable", failure }, 2e9, android),
      ).toEqual({ text, warning: true });
    },
  );

  it("says that the kept list could not be read, with no size", () => {
    expect(spaceWords({ kind: "kept-unreadable" }, 2e9, false)).toEqual({
      text: m.settings_attachment_space_kept_unreadable(),
      warning: true,
    });
  });

  it("warns about uncertain ownership instead of showing totals or blaming tabs", () => {
    const usage = { kept: 8e6, notKept: 1e6, repairNeeded: true } as const;
    expect(spaceWords({ kind: "read", usage }, 2e9, false)).toEqual({
      text: m.settings_attachment_space_repair(),
      warning: true,
    });
    expect(clearedNotice({ freed: 0, files: 0, usage })).toBe(
      m.notice_attachment_space_repair(),
    );
  });

  it("shows no size while the store is read", () => {
    expect(spaceWords({ kind: "reading" }, 2e9, false)).toEqual({
      text: m.settings_attachment_space_reading(),
      warning: false,
    });
  });
});

describe("the notice of a clear", () => {
  it.each([
    [
      { freed: 340e6, files: 3, usage: { kept: 0, notKept: 0 } },
      m.notice_attachment_space_cleared({ size: dataSize(340e6) }),
    ],
    [
      { freed: 0, files: 0, usage: { kept: 0, notKept: 5e6 } },
      m.notice_attachment_space_clear_open(),
    ],
    [
      { freed: 0, files: 0, usage: { kept: 9e6, notKept: 0 } },
      m.notice_attachment_space_clear_none(),
    ],
  ] as const)("tells what a clear freed (%#)", (eviction, text) => {
    expect(clearedNotice(eviction)).toBe(text);
  });

  it.effect("asks once, then clears and tells what it freed", () =>
    Effect.gen(function* () {
      let clears = 0;
      const space = stubService<AttachmentSpaceShape>("AttachmentSpace", {
        clear: Effect.sync(() => {
          clears++;
          return { freed: 2e9, files: 4, usage: { kept: 0, notKept: 0 } };
        }),
      });
      const notifier = testNotifier();
      let asked = 0;
      const confirm = (answer: boolean) =>
        Effect.sync(() => {
          asked++;
          return answer;
        });
      yield* clearUnkeptFiles(space, confirm(false)).pipe(
        Effect.provideService(Notifier, notifier.service),
      );
      const afterNo = { asked, clears, notices: notifier.notices.length };
      yield* clearUnkeptFiles(space, confirm(true)).pipe(
        Effect.provideService(Notifier, notifier.service),
      );
      expect(afterNo).toEqual({ asked: 1, clears: 0, notices: 0 });
      expect({ asked, clears }).toEqual({ asked: 2, clears: 1 });
      expect(notifier.notices.map(({ messages }) => messages[0])).toEqual([
        m.notice_attachment_space_cleared({ size: dataSize(2e9) }),
      ]);
    }),
  );
});

describe("the storage rows", () => {
  const contextWith = (
    services: Context.Context<never>,
  ): SettingTabContext => ({
    tab: testSettingTab(services).tab,
    app: stubService<App>("App", {}),
    manifest: stubService<PluginManifest>("PluginManifest", {}),
    slot: () => [],
    whenShown: () => {},
  });

  it("gives no row on a host with no attachment space", () => {
    expect(
      attachmentSpaceItems(
        contextWith(
          Context.make(AttachmentSpace, AttachmentSpace.of(Option.none())),
        ),
      ),
    ).toEqual([]);
    expect(attachmentSpaceItems(contextWith(Context.empty()))).toEqual([]);
  });

  it.effect(
    "names no file source in the words of the space, as every source downloads a removed PDF again",
    () =>
      Effect.gen(function* () {
        const opened = vi
          .spyOn(ConfirmationModal.prototype, "open")
          .mockImplementation(() => {});
        const space = stubService<AttachmentSpaceShape>("AttachmentSpace", {
          changes: Stream.never,
        });
        const [group] = attachmentSpaceItems(
          contextWith(
            Context.make(
              AttachmentSpace,
              AttachmentSpace.of(Option.some(space)),
            ),
          ),
        );
        const items =
          group !== undefined && "type" in group && group.type === "group"
            ? (group.items ?? [])
            : [];
        const clear = items.filter(
          ({ id }) => id === "settings_attachment_space_clear",
        );
        for (const component of clear.flatMap(
          (row) => renderRow(row).components,
        ))
          if (component instanceof ButtonComponent) component.click();
        yield* Effect.yieldNow;
        const modal = opened.mock.instances.at(-1) as
          | ConfirmationModal
          | undefined;
        opened.mockRestore();
        const words = [
          ...items.map((item) =>
            "desc" in item && typeof item.desc === "string" ? item.desc : "",
          ),
          modal?.contentEl.textContent,
          ...[securityError, otherError].flatMap((failure) =>
            [true, false].map(
              (android) =>
                spaceWords({ kind: "unavailable", failure }, 2e9, android).text,
            ),
          ),
        ];
        expect({
          modal: modal !== undefined,
          cloud: words.filter((text) => text?.includes("ZotLit Cloud")),
        }).toEqual({ modal: true, cloud: [] });
      }),
  );

  it("gives the space in use, the limit and the clear in one group", () => {
    const space = stubService<AttachmentSpaceShape>("AttachmentSpace", {});
    const [group, ...rest] = attachmentSpaceItems(
      contextWith(
        Context.make(AttachmentSpace, AttachmentSpace.of(Option.some(space))),
      ),
    );
    expect(rest).toEqual([]);
    const ids =
      group !== undefined && "type" in group && group.type === "group"
        ? (group.items ?? []).map((item) => item.id)
        : [];
    expect(ids).toEqual([
      "settings_attachment_space_usage",
      "settings_attachment_space_limit",
      "settings_attachment_space_clear",
    ]);
    const limit =
      group !== undefined && "type" in group && group.type === "group"
        ? group.items?.[1]
        : undefined;
    const desc = limit && "desc" in limit ? limit.desc : null;
    expect(desc).toBe(
      m.settings_attachment_space_limit_desc({ size: dataSize(2e9) }),
    );
  });
});

describe("the file sync source row", () => {
  const contextWith = (
    services: Context.Context<never>,
  ): SettingTabContext => ({
    tab: testSettingTab(services).tab,
    app: stubService<App>("App", {}),
    manifest: stubService<PluginManifest>("PluginManifest", {}),
    slot: () => [],
    whenShown: () => {},
  });

  const syncOf = (
    ids: readonly FileSyncSourceId[],
    stored: FileSyncSourceId | null,
    chosen?: Deferred.Deferred<FileSyncSourceId>,
  ) =>
    Context.make(
      FileSync,
      stubService<FileSyncShape>("FileSync", {
        offered: ids.map((id) =>
          stubService<FileSyncSource>(`source ${id}`, { id }),
        ),
        choice: Effect.succeed(stored),
        choose: (id) =>
          chosen
            ? Deferred.succeed(chosen, id).pipe(Effect.asVoid)
            : Effect.void,
      }),
    );

  it("gives no row while the build offers fewer than two sources", () => {
    expect([
      fileSyncItems(contextWith(Context.empty())),
      fileSyncItems(contextWith(syncOf([], null))),
      fileSyncItems(contextWith(syncOf(["zotlit-cloud"], "webdav"))),
    ]).toEqual([[], [], []]);
  });

  it.effect(
    "lists each offered source, shows the source that reads My Library, and stores the choice",
    () =>
      Effect.gen(function* () {
        const chosen = yield* Deferred.make<FileSyncSourceId>();
        const [group, ...rest] = fileSyncItems(
          contextWith(
            syncOf(["zotero-storage", "zotlit-cloud"], "webdav", chosen),
          ),
        );
        const row =
          group !== undefined && "type" in group && group.type === "group"
            ? group.items?.[0]
            : undefined;
        if (row === undefined)
          return expect.fail("no row of the file sync source");
        const setting = renderRow(row);
        const dropdown = setting.components.find(
          (control) => control instanceof DropdownComponent,
        );
        const shown = dropdown?.getValue();
        dropdown?.choose("zotero-storage");

        expect({
          rest,
          id: row.id,
          name: "name" in row ? row.name : null,
          options: dropdown?.options,
          shown,
          chosen: yield* Deferred.await(chosen),
        }).toEqual({
          rest: [],
          id: "settings_file_sync",
          name: m.settings_file_sync_name(),
          options: [
            {
              value: "zotero-storage",
              label: m.settings_file_sync_zotero_storage(),
            },
            {
              value: "zotlit-cloud",
              label: m.settings_file_sync_zotlit_cloud(),
            },
          ],
          shown: "zotlit-cloud",
          chosen: "zotero-storage",
        });
      }),
  );

  it("shows ZotLit Cloud with no choice on a build that offers it, and Zotero storage on one that does not", () => {
    const shownWith = (ids: readonly FileSyncSourceId[]) => {
      const [group] = fileSyncItems(contextWith(syncOf(ids, null)));
      const row =
        group !== undefined && "type" in group && group.type === "group"
          ? group.items?.[0]
          : undefined;
      if (row === undefined) throw new Error("no row of the file sync source");
      const dropdown = renderRow(row).components.find(
        (control) => control instanceof DropdownComponent,
      );
      const value = dropdown?.getValue();
      return dropdown?.options.find((option) => option.value === value)?.label;
    };
    expect([
      shownWith(["zotero-storage", "zotlit-cloud", "webdav"]),
      shownWith(["zotero-storage", "webdav"]),
    ]).toEqual([
      m.settings_file_sync_zotlit_cloud(),
      m.settings_file_sync_zotero_storage(),
    ]);
  });
});

describe("the WebDAV rows", () => {
  it("tells why an address does not work, and that http sends the password unencrypted", () => {
    expect(
      [
        "https://dav.example.org/dav",
        "",
        "http://nas.local:5005",
        "dav.example.org/dav",
        "https://reader:pw@dav.example.org",
        "https://dav.example.org/?x=1",
      ].map((entered) => webDavAddressWarning(entered)),
    ).toEqual([
      null,
      null,
      m.settings_webdav_address_clear_text(),
      m.settings_webdav_address_not_absolute(),
      m.settings_webdav_address_credentials(),
      m.settings_webdav_address_malformed(),
    ]);
  });

  it("shows the address, user name and password only while My Library reads from WebDAV", () => {
    const rowsOf = (stored: FileSyncSourceId) => {
      const services = Context.make(
        FileSync,
        stubService<FileSyncShape>("FileSync", {
          offered: (["zotero-storage", "webdav"] as const).map((id) =>
            stubService<FileSyncSource>(`source ${id}`, { id }),
          ),
          choice: Effect.succeed(stored),
        }),
      ).pipe(
        Context.add(
          WebDavAccount,
          stubService<WebDavAccountShape>("WebDavAccount", {
            entered: () => Effect.succeed(""),
          }),
        ),
      );
      const [group] = fileSyncItems({
        tab: testSettingTab(services).tab,
        app: stubService<App>("App", {}),
        manifest: stubService<PluginManifest>("PluginManifest", {}),
        slot: () => [],
        whenShown: () => {},
      });
      const items =
        group !== undefined && "type" in group && group.type === "group"
          ? (group.items ?? [])
          : [];
      return items.map((item) => [
        item.id,
        "visible" in item && typeof item.visible === "function"
          ? item.visible()
          : true,
      ]);
    };
    expect({
      webdav: rowsOf("webdav"),
      storage: rowsOf("zotero-storage"),
    }).toEqual({
      webdav: [
        ["settings_file_sync", true],
        ["settings_webdav_address", true],
        ["settings_webdav_user", true],
        ["settings_webdav_password", true],
      ],
      storage: [
        ["settings_file_sync", true],
        ["settings_webdav_address", false],
        ["settings_webdav_user", false],
        ["settings_webdav_password", false],
      ],
    });
  });
});
