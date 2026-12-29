// @vitest-environment happy-dom
import type { SettingTabContext } from "#obsidian/setting-tab/context.ts";
import { expect, it } from "@effect/vitest";
import { Context, Effect, Option } from "effect";
import type { App, PluginManifest } from "obsidian";

import { storageOrigins } from "@zotlit/cloud-contract/lines";
import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { Notifier } from "@zotlit/obsidian-kit/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import {
  attachmentSpaceItems,
  clearUnkeptFiles,
  webDavAddressWarning,
} from "./settings-rows.ts";
import type { AttachmentSpaceShape } from "./space.ts";
import { AttachmentSpace } from "./space.ts";

import { testSettingTab } from "#__fixtures__/setting-tab.ts";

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
    expect({ asked, clears, notices: notifier.notices.length }).toEqual({
      asked: 2,
      clears: 1,
      notices: 1,
    });
  }),
);

it("gives no storage row on a host with no attachment space", () => {
  const contextWith = (
    services: Context.Context<never>,
  ): SettingTabContext => ({
    tab: testSettingTab(services).tab,
    app: stubService<App>("App", {}),
    manifest: stubService<PluginManifest>("PluginManifest", {}),
    version: "2.0.0",
    slot: () => [],
    whenShown: () => {},
  });
  expect(
    attachmentSpaceItems(
      contextWith(
        Context.make(AttachmentSpace, AttachmentSpace.of(Option.none())),
      ),
    ),
  ).toEqual([]);
  expect(attachmentSpaceItems(contextWith(Context.empty()))).toEqual([]);
});

it("points a ZotLit Cloud address at the ZotLit Cloud file source only in a build that offers it", () => {
  const address = `${storageOrigins.beta}/zotero/`;
  expect(
    webDavAddressWarning(address, [{ id: "zotero-storage" }, { id: "webdav" }]),
  ).toBe("zotlit-cloud-not-offered");
  expect(
    webDavAddressWarning(address, [
      { id: "zotero-storage" },
      { id: "zotlit-cloud" },
      { id: "webdav" },
    ]),
  ).toBe("use-zotlit-cloud");
});
