import { expect, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import { onTestFinished } from "vitest";

import { layerTestObsidianEnv } from "@zotlit/obsidian-kit/__fixtures__/obsidian-env.ts";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";
import { FileSync } from "@zotlit/plugin-services/obsidian/attachment-file/file-sync.ts";
import { layerLanguagePack } from "@zotlit/plugin-services/obsidian/language-pack.ts";
import { layerPackDevice } from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__/managed-binary.ts";
import { AttachmentStore } from "@zotlit/plugin-services/worker/attachment-file/store.ts";

import { host } from "./host.ts";
import { mobileHost } from "./mobile/host.ts";
import { KeepOnDevice } from "./mobile/keep-on-device.ts";

it.effect(
  "brings its Chinese messages for a desktop and for a phone, and starts in them",
  () =>
    Effect.gen(function* () {
      onTestFinished(() => runtime.reset());
      expect(mobileHost.languagePacks).toBe(host.languagePacks);
      yield* Layer.build(
        layerLanguagePack(host.languagePacks).pipe(
          Layer.provide([
            layerPackDevice({}),
            layerTestObsidianEnv({ language: "zh" }),
          ]),
        ),
      );
      expect(runtime.getLocale()).toBe("zh-CN");
    }),
);

it("gives a desktop no Download full PDF, Remove from this device or Keep on this device: only the phone host composes them", () => {
  const keepOf = ({ features, fileMenu }: typeof host | typeof mobileHost) => ({
    service: features.some(({ services }) =>
      services.some(({ provides }) => provides.includes(KeepOnDevice)),
    ),
    paneMenu: features.some(({ registrations }) =>
      registrations.some(({ name }) => name === "KeepPaneMenu"),
    ),
    fileMenu: fileMenu.includes("keep-on-device"),
  });
  expect({ desktop: keepOf(host), phone: keepOf(mobileHost) }).toEqual({
    desktop: { service: false, paneMenu: false, fileMenu: false },
    phone: { service: true, paneMenu: true, fileMenu: true },
  });
});

it("offers online sources and a vault file store on desktop and mobile", () => {
  for (const { features } of [host, mobileHost]) {
    const provided = features.flatMap(({ services }) =>
      services.flatMap(({ provides }) => provides),
    );
    expect(provided).toContain(FileSync);
    expect(provided).toContain(AttachmentStore);
  }
});
