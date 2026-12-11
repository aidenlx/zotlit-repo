import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
import { describe, expect, it } from "@effect/vitest";
import { Context, Effect, Option } from "effect";
import type { App, PluginManifest } from "obsidian";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  attachmentSpaceItems,
  clearedNotice,
  clearUnkeptFiles,
  spaceWords,
} from "./settings-rows.ts";
import type { AttachmentSpaceShape } from "./space.ts";
import { AttachmentSpace } from "./space.ts";

import { testSettingTab } from "#__fixtures__/setting-tab.ts";
import { dataSize } from "#obsidian/library-source/settings-rows.ts";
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

  it("gives no row in a build with no ZotLit Cloud", () => {
    expect(
      attachmentSpaceItems(
        contextWith(
          Context.make(AttachmentSpace, AttachmentSpace.of(Option.none())),
        ),
      ),
    ).toEqual([]);
    expect(attachmentSpaceItems(contextWith(Context.empty()))).toEqual([]);
  });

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
    expect(typeof desc === "string" && desc.includes("2 GB")).toBe(true);
  });
});
