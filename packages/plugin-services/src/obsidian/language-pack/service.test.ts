import { it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Option, Stream } from "effect";
import { describe, expect } from "vitest";

import { createLanguagePackRuntime } from "@zotlit/obsidian-i18n";
import { runtime } from "@zotlit/plugin-messages/runtime.ts";

import { CHINESE_PACK, fakeDevice, startOn } from "./__fixtures__.ts";
import type { LanguagePack } from "./service.ts";
import { languagePackSettingCopy } from "./setting-copy.ts";

const PACK_URL =
  "https://github.com/aidenlx/zotlit/releases/download/res-2.0.0/zh-CN.json";

const watchKinds = Effect.fn("test.watchKinds")(function* (
  pack: LanguagePack["Service"],
) {
  const kinds: string[] = [];
  yield* pack.changes.pipe(
    Stream.drop(1),
    Stream.runForEach((situation) =>
      Effect.sync(() => kinds.push(situation.kind)),
    ),
    Effect.forkScoped({ startImmediately: true }),
  );
  return kinds;
});

const kindOf = (pack: LanguagePack["Service"]) =>
  Effect.map(pack.situation, (situation) => situation.kind);

const settingCopy = Effect.fn("test.settingCopy")(function* (
  pack: LanguagePack["Service"],
) {
  const situation = yield* pack.situation;
  return languagePackSettingCopy({
    plugin: pack.plugin,
    endonym: pack.endonym,
    situation,
    install: () => {},
  });
});

describe("Language Pack startup", () => {
  it.effect("offers a disclosed install without requesting the network", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      const pack = yield* startOn(device, { language: "zh" });

      expect(runtime.translate("hello")).toBe("world");
      expect(device.requests).toEqual([]);
      expect(pack.locale).toBe("zh-CN");
      const situation = yield* pack.situation;
      expect(situation).toEqual({
        kind: "offered",
        pack: { fileName: "zh-CN.json", origin: "github.com/aidenlx/zotlit" },
      });
    }),
  );

  it.effect(
    "renders the consent copy in the target language, naming the Endonym",
    () =>
      Effect.gen(function* () {
        const pack = yield* startOn(fakeDevice(), { language: "zh" });

        expect(pack.endonym).toBe("简体中文");
        expect(
          runtime.translateTarget("notice_language_pack_install", {
            plugin: "ZotLit",
            language: pack.endonym,
          }),
        ).toBe("ZotLit 简体中文 语言包可用。");
        expect(
          runtime.translateTarget("notice_language_pack_decline_action"),
        ).toBe("不再询问");
        expect(
          runtime.translateTarget("notice_language_pack_downloading", {
            plugin: "ZotLit",
          }),
        ).toBe("正在下载 ZotLit 语言包…");
        expect(
          runtime.translateTarget("notice_language_pack_restart", {
            plugin: "ZotLit",
          }),
        ).toBe("重启 Obsidian 以应用 ZotLit 语言包。");
        const offered = yield* settingCopy(pack);
        expect(offered?.name).toBe("语言包");
        expect(offered?.desc).toBe(
          "以 简体中文 显示 ZotLit 界面。安装时将下载语言包。",
        );
        expect(offered?.install).toMatchObject({
          label: "安装",
          disabled: false,
        });
        expect(runtime.translate("hello")).toBe("world");
        expect(runtime.translate("workbench_tab_match")).toBe("Match");
      }),
  );

  it.effect.each(["zh", "zh-CN"])(
    "keeps shared editor labels in English before installing the native %s pack",
    (language) =>
      Effect.gen(function* () {
        const pack = yield* startOn(fakeDevice(), { language });

        expect(pack.locale).toBe("zh-CN");
        expect(runtime.translate("workbench_tab_match")).toBe("Match");
        expect(runtime.translate("workbench_explorer_section_common")).toBe(
          "Common fields",
        );
        expect(runtime.translate("workbench_explorer_menu_copy_value")).toBe(
          "Copy value",
        );
      }),
  );

  it.effect(
    "falls back to the locale code for a language outside Obsidian's set",
    () =>
      Effect.gen(function* () {
        const pack = yield* startOn(fakeDevice(), { language: "zh-CN" });

        expect(pack.endonym).toBe("zh-CN");
      }),
  );

  it.effect.each(["en", "fr"])(
    "has nothing to offer for %s, which ZotLit ships no pack for",
    (language) =>
      Effect.gen(function* () {
        const pack = yield* startOn(fakeDevice(), { language });

        expect(pack.locale).toBe("en");
        const situation = yield* pack.situation;
        expect(situation).toEqual({ kind: "unavailable" });
        const settingCopyResult = yield* settingCopy(pack);
        expect(settingCopyResult).toBeUndefined();
        expect(runtime.translateTarget("settings_language_pack_name")).toBe(
          "Language pack",
        );
        expect(runtime.translate("workbench_tab_match")).toBe("Match");
        const failed = yield* Effect.flip(pack.install);
        expect(failed._tag).toBe("NoLanguagePack");
        yield* pack.decline;
      }),
  );

  it.effect("exposes the Endonym of the base language", () =>
    Effect.gen(function* () {
      const pack = yield* startOn(fakeDevice(), { language: "en" });

      expect(pack.endonym).toBe("English");
    }),
  );

  it.effect("a device-storage read failure fails startup", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      device.loadLocalStorage = () => {
        throw new Error("storage unavailable");
      };

      const failed = yield* Effect.flip(startOn(device, { language: "zh" }));

      expect(failed.message).toBe("storage unavailable");
      expect(device.requests).toEqual([]);
      expect(runtime.translate("hello")).toBe("world");
    }),
  );

  it.effect("a consent read failure fails startup", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      let reads = 0;
      device.loadLocalStorage = () => {
        reads += 1;
        if (reads === 2) throw new Error("storage unavailable");
        return null;
      };

      const failed = yield* Effect.flip(startOn(device, { language: "zh" }));

      expect(failed.message).toBe("storage unavailable");
      expect(device.requests).toEqual([]);
      expect(runtime.translate("hello")).toBe("world");
    }),
  );
});

describe("Language Pack install", () => {
  it.effect("downloads, validates, caches, and applies after restart", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      const pack = yield* startOn(device, { language: "zh" });
      const kinds = yield* watchKinds(pack);

      const installResult = yield* pack.install;
      expect(installResult).toEqual({ fileName: "zh-CN.json" });

      expect(device.requests).toEqual([PACK_URL]);
      expect(kinds).toEqual(["downloading", "restart-pending"]);

      const downloaded = yield* settingCopy(pack);

      expect(downloaded?.install).toBeUndefined();
      expect(runtime.translate("hello")).toBe("world");
      expect([...device.storage.keys()].toSorted()).toEqual([
        "zotlit:i18n:consent:zh-CN",
        "zotlit:i18n:pack:2.0.0:zh-CN",
      ]);

      const restarted = yield* startOn(device, { language: "zh" });
      expect(restarted.locale).toBe("zh-CN");
      const kind = yield* kindOf(restarted);
      expect(kind).toBe("active");
      const settingCopyResult = yield* settingCopy(restarted);
      expect(settingCopyResult).toBeUndefined();
      expect(runtime.translate("hello")).toBe("世界（测试）");
      expect(runtime.translate("workbench_tab_match")).toBe("匹配（测试包）");
      expect(runtime.translate("workbench_explorer_section_common")).toBe(
        "Common fields",
      );
      expect(device.requests).toHaveLength(1);
    }),
  );

  it.effect("names the pre-release Resource Release it downloads from", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      const pack = yield* startOn(device, {
        language: "zh",
        pluginVersion: "2.0.0-beta.4",
      });

      yield* pack.install;

      expect(device.requests).toEqual([
        "https://github.com/aidenlx/zotlit/releases/download/res-2.0.0-beta.4/zh-CN.json",
      ]);
    }),
  );

  it.effect(
    "settings install remains available after a persisted decline, distinct from the initial offer",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        const pack = yield* startOn(device, { language: "zh" });
        const kinds = yield* watchKinds(pack);

        yield* pack.decline;
        expect(kinds).toEqual(["installable"]);

        const restarted = yield* startOn(device, {
          language: "zh",
          pluginVersion: "3.0.0",
        });
        const kind = yield* kindOf(restarted);
        expect(kind).toBe("installable");
        expect(device.requests).toEqual([]);

        const installResult = yield* restarted.install;
        expect(installResult).toEqual({ fileName: "zh-CN.json" });
        const pendingKind = yield* kindOf(restarted);
        expect(pendingKind).toBe("restart-pending");

        const afterInstall = yield* startOn(device, {
          language: "zh",
          pluginVersion: "3.0.0",
        });
        const afterInstallKind = yield* kindOf(afterInstall);
        expect(afterInstallKind).toBe("active");
        expect(runtime.translate("hello")).toBe("世界（测试）");
      }),
  );

  it.effect(
    "a plugin update refreshes in the background under existing consent, one download every caller shares",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        yield* (yield* startOn(device, {
          language: "zh",
          pluginVersion: "1.0.0",
        })).install;

        const updated = yield* startOn(device, {
          language: "zh",
          pluginVersion: "2.0.0",
        });
        const first = yield* watchKinds(updated);
        const second = yield* watchKinds(updated);

        const kind = yield* kindOf(updated);
        expect(kind).toBe("downloading");
        expect(runtime.translate("hello")).toBe("world");
        expect((yield* settingCopy(updated))?.install).toMatchObject({
          disabled: true,
        });
        const results = yield* Effect.all([updated.install, updated.install], {
          concurrency: "unbounded",
        });
        expect(results).toEqual([
          { fileName: "zh-CN.json" },
          { fileName: "zh-CN.json" },
        ]);

        expect(first).toEqual(["restart-pending"]);
        expect(second).toEqual(["restart-pending"]);
        expect(device.requests).toHaveLength(2);
        expect(runtime.translate("hello")).toBe("world");

        yield* startOn(device, { language: "zh", pluginVersion: "2.0.0" });
        expect(runtime.translate("hello")).toBe("世界（测试）");
        expect(device.requests).toHaveLength(2);
      }),
  );

  it.effect("concurrent installs share one download", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      const pack = yield* startOn(device, { language: "zh" });

      const first = yield* Effect.forkChild(pack.install, {
        startImmediately: true,
      });
      const kind = yield* kindOf(pack);
      expect(kind).toBe("downloading");
      expect((yield* settingCopy(pack))?.install).toMatchObject({
        disabled: true,
      });
      const second = yield* Effect.forkChild(pack.install, {
        startImmediately: true,
      });

      const firstResult = yield* Fiber.join(first);
      expect(firstResult).toEqual({ fileName: "zh-CN.json" });
      const secondResult = yield* Fiber.join(second);
      expect(secondResult).toEqual({ fileName: "zh-CN.json" });
      expect(device.requests).toHaveLength(1);
    }),
  );

  it.effect.each([
    ["invalid JSON", "not json"],
    [
      "wrong schema",
      JSON.stringify({ schemaVersion: 2, locale: "zh-CN", messages: {} }),
    ],
    [
      "wrong locale",
      JSON.stringify({ schemaVersion: 1, locale: "fr", messages: {} }),
    ],
    ["failed download", { status: 503, text: "unavailable" }],
    ["offline", new Error("offline")],
  ] as const)(
    "a %s fails install and leaves the base pack installed",
    ([, answer]) =>
      Effect.gen(function* () {
        const pack = yield* startOn(fakeDevice(answer), { language: "zh" });

        const failed = yield* Effect.flip(pack.install);

        expect(failed._tag).toBe("LanguagePackDownloadFailed");
        expect(failed.message).not.toBe("");
        const kind = yield* kindOf(pack);
        expect(kind).toBe("installable");
        expect(runtime.translate("hello")).toBe("world");
      }),
  );

  it.effect("names the status a download answered with", () =>
    Effect.gen(function* () {
      const pack = yield* startOn(
        fakeDevice({ status: 503, text: "unavailable" }),
        { language: "zh" },
      );

      const failed = yield* Effect.flip(pack.install);

      expect(failed.message).toBe(`${PACK_URL} responded 503`);
    }),
  );

  it.effect("names a dropped connection by the transport's error", () =>
    Effect.gen(function* () {
      const pack = yield* startOn(fakeDevice(new Error("offline")), {
        language: "zh",
      });

      expect((yield* Effect.flip(pack.install)).message).toBe("offline");
    }),
  );

  it.effect("tells a pack from a newer lineage apart: update the plugin", () =>
    Effect.gen(function* () {
      const newer = JSON.stringify({
        schemaVersion: 2,
        locale: "zh-CN",
        messages: {},
      });
      const pack = yield* startOn(fakeDevice(newer), { language: "zh" });

      const failed = yield* Effect.flip(pack.install);

      expect(failed).toMatchObject({
        _tag: "LanguagePackDownloadFailed",
        updateNeeded: true,
      });
    }),
  );

  it.effect("a consent write failure fails install before any download", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      device.saveLocalStorage = () => {
        throw new Error("storage unavailable");
      };
      const pack = yield* startOn(device, { language: "zh" });

      const failed = yield* Effect.flip(pack.install);

      expect(failed).toMatchObject({
        _tag: "LanguagePackStorageFailed",
        message: "storage unavailable",
      });
      expect(device.requests).toEqual([]);
      expect(runtime.translate("hello")).toBe("world");
    }),
  );

  it.effect(
    "a download-cache write failure fails install; a decline write failure fails decline",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        const save = device.saveLocalStorage;
        let saves = 0;
        device.saveLocalStorage = (key, value) => {
          saves += 1;
          if (saves === 2) throw new Error("storage unavailable");
          save(key, value);
        };
        const pack = yield* startOn(device, { language: "zh" });

        expect((yield* Effect.flip(pack.install)).message).toBe(
          "storage unavailable",
        );
        const kind = yield* kindOf(pack);
        expect(kind).toBe("installable");
        expect(runtime.translate("hello")).toBe("world");

        const declining = fakeDevice();
        declining.saveLocalStorage = () => {
          throw new Error("storage unavailable");
        };
        const offered = yield* startOn(declining, { language: "zh" });
        expect((yield* Effect.flip(offered.decline)).message).toBe(
          "storage unavailable",
        );
        expect(declining.requests).toEqual([]);
      }),
  );
});

describe("Language Pack reset", () => {
  it.effect(
    "clears the cache and consent, so the next start offers again",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        const pack = yield* startOn(device, { language: "zh" });
        yield* pack.install;
        const kinds = yield* watchKinds(pack);

        yield* pack.reset;

        expect([...device.storage.keys()]).toEqual([]);
        expect(kinds).toEqual(["installable"]);

        const restarted = yield* startOn(device, { language: "zh" });
        const kind = yield* kindOf(restarted);
        expect(kind).toBe("offered");
        expect(runtime.translate("hello")).toBe("world");
      }),
  );

  it.effect(
    "leaves an active pack running until restart; the next start offers again",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        yield* (yield* startOn(device, { language: "zh" })).install;
        const restarted = yield* startOn(device, { language: "zh" });
        const kind = yield* kindOf(restarted);
        expect(kind).toBe("active");

        yield* restarted.reset;

        expect([...device.storage.keys()]).toEqual([]);
        const resetKind = yield* kindOf(restarted);
        expect(resetKind).toBe("active");
        expect(runtime.translate("workbench_tab_match")).toBe("匹配（测试包）");

        const afterReset = yield* startOn(device, { language: "zh" });
        const afterResetKind = yield* kindOf(afterReset);
        expect(afterResetKind).toBe("offered");
        expect(runtime.translate("workbench_tab_match")).toBe("Match");
        expect(runtime.translate("workbench_explorer_section_common")).toBe(
          "Common fields",
        );
      }),
  );

  it.effect(
    "offers the pack again in both builds after a reset and downgrade",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        const older = { language: "zh-CN", pluginVersion: "2.0.0" };
        const newer = { language: "zh-CN", pluginVersion: "2.0.1" };

        yield* (yield* startOn(device, older)).install;
        const on = yield* startOn(device, older);
        const kind = yield* kindOf(on);
        expect(kind).toBe("active");

        const updated = yield* startOn(device, newer);
        const refreshExit = yield* Option.getOrThrow(updated.refresh);
        expect(refreshExit).toEqual(Exit.succeed({ fileName: "zh-CN.json" }));
        const restarted = yield* startOn(device, newer);
        const restartedKind = yield* kindOf(restarted);
        expect(restartedKind).toBe("active");
        expect(runtime.translate("hello")).toBe("世界（测试）");

        yield* restarted.reset;
        const resetKind = yield* kindOf(restarted);
        expect(resetKind).toBe("active");
        expect(runtime.translate("hello")).toBe("世界（测试）");

        const downgraded = yield* startOn(device, older);
        const downgradedKind = yield* kindOf(downgraded);
        expect(downgradedKind).toBe("offered");
        const upgraded = yield* startOn(device, newer);
        const upgradedKind = yield* kindOf(upgraded);
        expect(upgradedKind).toBe("offered");
      }),
  );

  it.effect(
    "interrupts a download in flight before it is cached, and every install joined to it",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        const pack = yield* startOn(device, { language: "zh" });

        const install = yield* Effect.forkChild(pack.install, {
          startImmediately: true,
        });
        yield* pack.reset;
        const exit = yield* Fiber.await(install);

        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
        expect([...device.storage.keys()]).toEqual([]);
        const kind = yield* kindOf(pack);
        expect(kind).toBe("installable");
      }),
  );

  it.effect("clears locales the current session does not use", () =>
    Effect.gen(function* () {
      const device = fakeDevice();
      yield* (yield* startOn(device, { language: "zh" })).install;
      device.storage.set("zotlit:i18n:pack:1.0.0:es", "old pack");
      device.storage.set("zotlit:i18n:consent:es", "declined");

      const english = yield* startOn(device, { language: "en" });
      yield* english.reset;

      expect([...device.storage.keys()]).toEqual([]);
    }),
  );
});

describe("Language Packs of two plugins on one device", () => {
  const reader = {
    catalog: {
      baseLocale: "en",
      packs: { "zh-CN": { fileName: "zh-CN.json" } },
    },
    runtime: createLanguagePackRuntime({
      schemaVersion: 1,
      locale: "en",
      messages: { hello: "reader world" },
    }),
    namespace: "zotlit-reader",
    repository: "aidenlx/zotlit-reader",
  } as const;

  it.effect(
    "clears every version for either plugin and preserves the other plugin's data",
    () =>
      Effect.gen(function* () {
        const zotlitData = {
          "zotlit:i18n:pack:2.0.0:zh-CN": CHINESE_PACK,
          "zotlit:i18n:pack:2.0.1:zh-CN": CHINESE_PACK,
          "zotlit:i18n:consent:zh-CN": "accepted",
        };
        const readerData = {
          "zotlit-reader:i18n:pack:2.0.0:zh-CN": CHINESE_PACK,
          "zotlit-reader:i18n:pack:2.0.1:zh-CN": CHINESE_PACK,
          "zotlit-reader:i18n:consent:zh-CN": "accepted",
        };
        const otherData = { "zotlit:i18n:preferences": "other data" };
        const startingData = { ...zotlitData, ...readerData, ...otherData };
        const device = fakeDevice();
        for (const [key, value] of Object.entries(startingData)) {
          device.storage.set(key, value);
        }

        const zotlit = yield* startOn(device, { language: "zh-CN" });
        yield* zotlit.reset;
        expect(Object.fromEntries(device.storage)).toEqual({
          ...readerData,
          ...otherData,
        });

        for (const [key, value] of Object.entries(zotlitData)) {
          device.storage.set(key, value);
        }
        const readerPack = yield* startOn(device, {
          language: "zh-CN",
          identity: reader,
        });
        yield* readerPack.reset;
        expect(Object.fromEntries(device.storage)).toEqual({
          ...zotlitData,
          ...otherData,
        });
      }),
  );

  it.effect(
    "keeps each plugin's pack cache and consent under its own namespace at one version",
    () =>
      Effect.gen(function* () {
        const device = fakeDevice();
        const zotlit = yield* startOn(device, { language: "zh" });
        const readerPack = yield* startOn(device, {
          language: "zh",
          identity: reader,
        });

        yield* readerPack.install;
        yield* zotlit.decline;

        expect(device.requests).toEqual([
          "https://github.com/aidenlx/zotlit-reader/releases/download/res-2.0.0/zh-CN.json",
        ]);
        expect(Object.fromEntries(device.storage)).toEqual({
          "zotlit-reader:i18n:pack:2.0.0:zh-CN": CHINESE_PACK,
          "zotlit-reader:i18n:consent:zh-CN": "accepted",
          "zotlit:i18n:consent:zh-CN": "declined",
        });

        const restartedZotlit = yield* startOn(device, { language: "zh" });
        const restartedReader = yield* startOn(device, {
          language: "zh",
          identity: reader,
        });
        const kind = yield* kindOf(restartedReader);
        expect(kind).toBe("active");
        const zotlitKind = yield* kindOf(restartedZotlit);
        expect(zotlitKind).toBe("installable");
        expect(reader.runtime.translate("hello")).toBe("世界（测试）");
        expect(runtime.translate("hello")).toBe("world");

        yield* restartedReader.reset;

        expect(Object.fromEntries(device.storage)).toEqual({
          "zotlit:i18n:consent:zh-CN": "declined",
        });
      }),
  );
});
