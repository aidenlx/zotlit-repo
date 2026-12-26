// @vitest-environment happy-dom
import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Notice,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { settingsSlice } from "@zotlit/plugin-services/core/settings/slice.ts";
import {
  acceptedPins,
  damagedPack,
  packFile,
} from "@zotlit/plugin-services/obsidian/managed-binary/__fixtures__.ts";
import { coreEntry } from "@zotlit/plugin-services/obsidian/managed-binary/core-entry.ts";
import { ResourcePackPlatform } from "@zotlit/plugin-services/obsidian/managed-binary/pack-platform.ts";

import type { VaultPlugin } from "./__fixtures__/vault-window.ts";
import { DIR, vaultWindow } from "./__fixtures__/vault-window.ts";
import { defineHost, settingsDefinitionOf } from "./compose.ts";
import { defineFeature } from "./feature.ts";
import type { CorePackCheck } from "./pack-gate.ts";
import { shellStart } from "./plugin.ts";

setMockPlatform({ isMacOS: true, isWin: false });

const ENTRY = "pdf-engine";
const contents = (text: string) => ({
  [ENTRY]: new TextEncoder().encode(text),
});
const packs = {
  "9.0.0": await packFile(contents("old")),
  "9.1.0": await packFile(contents("current")),
  "9.2.0": await packFile(contents("new")),
};
type Version = keyof typeof packs;
const currentPins = await acceptedPins(contents("current"));

const release = (version: Version) => ({
  repo: "aidenlx/zotlit-resources",
  version,
  bytes: 6_400_000,
});

/** A plugin of one feature, which says when it starts and reads an entry of the pack on demand. */
function plugin(
  id: "zotlit" | "zotlit-reader",
  pack: Version,
  pins = currentPins,
) {
  const runs: { readEntry: () => Promise<string> }[] = [];
  const settings = [
    settingsSlice({ "test.key": Schema.String }, { "test.key": "default" }),
  ];
  const probe = defineFeature({
    name: "probe",
    settings,
    onload: ({ bridge, read }) => {
      const entry = coreEntry(read(ResourcePackPlatform).core, {
        source: ENTRY,
        label: "PDF engine",
      });
      runs.push({
        readEntry: () =>
          bridge.runPromise(
            Effect.map(entry, ({ bytes }) => new TextDecoder().decode(bytes)),
          ),
      });
    },
  });
  const corePack: CorePackCheck =
    id === "zotlit" ? "own-version" : "pinned-entries";
  const host = defineHost<readonly [typeof probe], never>({
    features: [probe],
    settings: {
      definition: settingsDefinitionOf([probe]),
      migrateV10: () => ({ "test.key": "migrated" }),
    },
    languagePacks: {},
    corePack,
    settingTab: { top: [], pages: [] },
    fileMenu: [],
    folderMenu: [],
  });
  const vaultPlugin: VaultPlugin = {
    id,
    name: id === "zotlit" ? "ZotLit" : "ZotLit Reader",
    version: pack,
    start: shellStart(host),
    pack: release(pack),
    pins,
  };
  return { ...vaultPlugin, runs };
}

const download = (version: string) =>
  Promise.resolve(packs[version as Version] ?? null);

function openVault(answer: Parameters<typeof vaultWindow>[0] = download) {
  const window = vaultWindow(answer);
  open.add(window);
  return window;
}
const open = new Set<ReturnType<typeof vaultWindow>>();

afterEach(() => {
  for (const window of open) window.unloadAll();
  open.clear();
  Notice.instances.length = 0;
  vi.unstubAllGlobals();
});

describe("ZotLit behind the gate", () => {
  it.each<{ name: string; installed: Version | null }>([
    { name: "no pack", installed: null },
    { name: "a pack older than ZotLit", installed: "9.0.0" },
    { name: "a pack newer than ZotLit", installed: "9.2.0" },
  ])(
    "starts no feature with $name, and starts once one select installed its pack",
    async ({ installed }) => {
      const window = openVault();
      if (installed) window.putPack(installed, packs[installed]);
      const zotlit = plugin("zotlit", "9.1.0");
      await window.enable(zotlit);
      await expect.poll(() => window.prompts()).toHaveLength(1);
      expect(zotlit.runs).toHaveLength(0);

      window.prompts()[0]!();
      await expect.poll(() => zotlit.runs).toHaveLength(1);
      await window.quiet();
      expect(window.installs).toEqual([
        { repo: "aidenlx/zotlit-resources", version: "9.1.0" },
      ]);
      expect(window.prompts()).toEqual([]);
      expect(zotlit.runs).toHaveLength(1);
      expect(await zotlit.runs[0]!.readEntry()).toBe("current");
    },
  );

  it.each<[string, () => Promise<null>]>([
    ["answers false", () => Promise.resolve(null)],
    ["throws", () => Promise.reject(new Error("offline"))],
  ])("asks to try again when Obsidian %s", async (_, fails) => {
    let answer: Parameters<typeof vaultWindow>[0] = fails;
    const window = openVault((version) => answer(version));
    const zotlit = plugin("zotlit", "9.1.0");
    await window.enable(zotlit);
    await expect.poll(() => window.prompts()).toHaveLength(1);
    window.prompts()[0]!();
    await window.quiet();
    await expect.poll(() => window.prompts()).toHaveLength(1);
    expect(window.installs).toHaveLength(1);
    expect(zotlit.runs).toHaveLength(0);

    answer = download;
    window.prompts()[0]!();
    await expect.poll(() => zotlit.runs).toHaveLength(1);
  });

  it("opens its settings again when the user installed the pack from them", async () => {
    const window = openVault();
    const zotlit = plugin("zotlit", "9.1.0");
    await window.enable(zotlit);
    await expect.poll(() => window.prompts()).toHaveLength(1);
    window.setting.isOpen = true;
    window.setting.openTabById("zotlit");

    window.prompts()[0]!();
    await expect.poll(() => zotlit.runs).toHaveLength(1);
    await expect.poll(() => window.setting.activeTab?.id).toBe("zotlit");
  });

  it("migrates its settings before the user installs the pack", async () => {
    const window = openVault();
    const data = `${DIR}/zotlit/data.json`;
    window.files.set(data, JSON.stringify({ __VERSION__: 10 }));
    await window.enable(plugin("zotlit", "9.1.0"));
    await expect
      .poll(() => JSON.parse(String(window.files.get(data))) as unknown)
      .toMatchObject({ "test.key": "migrated" });
  });
});

describe("ZotLit with its pack", () => {
  it("starts again behind the gate when the pack is removed, and starts its features when it is back", async () => {
    const window = openVault();
    window.putPack("9.1.0", packs["9.1.0"]);
    const zotlit = plugin("zotlit", "9.1.0");
    await window.enable(zotlit);
    expect(zotlit.runs).toHaveLength(1);
    await window.quiet();
    expect(window.prompts()).toEqual([]);

    window.removePack();
    await expect.poll(() => window.prompts()).toHaveLength(1);
    expect(zotlit.runs).toHaveLength(1);

    window.putPack("9.1.0", packs["9.1.0"]);
    await expect.poll(() => zotlit.runs).toHaveLength(2);
    expect(window.prompts()).toEqual([]);
  });

  it("goes on when Obsidian turns another plugin on or off", async () => {
    const window = openVault();
    window.putPack("9.1.0", packs["9.1.0"]);
    const zotlit = plugin("zotlit", "9.1.0");
    await window.enable(zotlit);
    window.announce();
    await window.quiet();
    expect(zotlit.runs).toHaveLength(1);
  });

  it("asks to install a damaged pack again, and starts with the new copy", async () => {
    const window = openVault();
    window.putPack("9.1.0", packs["9.0.0"]);
    const zotlit = plugin("zotlit", "9.1.0");
    await window.enable(zotlit);
    await expect(zotlit.runs[0]!.readEntry()).rejects.toThrow();
    await expect.poll(() => window.prompts()).toHaveLength(1);

    window.prompts()[0]!();
    await expect.poll(() => zotlit.runs).toHaveLength(2);
    expect(await zotlit.runs[1]!.readEntry()).toBe("current");
    expect(window.prompts()).toEqual([]);
  });
});

describe("ZotLit Reader", () => {
  it("installs the pack that it pins without ZotLit", async () => {
    const window = openVault();
    window.putPack("9.0.0", packs["9.0.0"]);
    const reader = plugin("zotlit-reader", "9.1.0");
    await window.enable(reader);
    await expect.poll(() => window.prompts()).toHaveLength(1);
    expect(reader.runs).toHaveLength(0);
    window.prompts()[0]!();
    await expect.poll(() => reader.runs).toHaveLength(1);
  });

  it("starts with a pack of another version that holds its entries", async () => {
    const window = openVault();
    window.putPack("9.2.0", packs["9.1.0"]);
    const reader = plugin("zotlit-reader", "9.1.0");
    await window.enable(reader);
    await window.quiet();
    expect(reader.runs).toHaveLength(1);
    expect(window.prompts()).toEqual([]);
  });

  it("repairs a damaged pack of ZotLit with the version that is installed", async () => {
    const window = openVault();
    window.putPack("9.2.0", damagedPack(packs["9.1.0"]));
    const reader = plugin("zotlit-reader", "9.1.0");
    await window.enable(reader);
    await expect(reader.runs[0]!.readEntry()).rejects.toThrow();
    await expect.poll(() => window.prompts()).toHaveLength(1);
    window.prompts()[0]!();
    await expect
      .poll(() => window.installs.map(({ version }) => version))
      .toEqual(["9.2.0"]);
  });

  it("beside a newer ZotLit, leaves the notice to ZotLit, so one select starts both", async () => {
    const window = openVault();
    const pins = await acceptedPins(contents("new"));
    const reader = plugin("zotlit-reader", "9.1.0", pins);
    const zotlit = plugin("zotlit", "9.2.0", pins);
    await window.enable(reader, zotlit);
    await expect.poll(() => window.prompts()).toHaveLength(1);

    window.prompts()[0]!();
    await expect.poll(() => reader.runs).toHaveLength(1);
    await expect.poll(() => zotlit.runs).toHaveLength(1);
    await window.quiet();
    expect(window.installs.map(({ version }) => version)).toEqual(["9.2.0"]);
    expect(window.prompts()).toEqual([]);
  });

  it("asks for the pack itself beside a ZotLit from before the pack", async () => {
    const window = openVault();
    const reader = plugin("zotlit-reader", "9.1.0");
    const zotlit = plugin("zotlit", "9.0.0");
    await window.enable(
      { ...zotlit, start: () => Promise.resolve(undefined) },
      reader,
    );
    await expect.poll(() => window.prompts()).toHaveLength(1);
    window.prompts()[0]!();
    await expect.poll(() => reader.runs).toHaveLength(1);
    expect(window.installs.map(({ version }) => version)).toEqual(["9.1.0"]);
  });

  it("beside ZotLit with another pin, leaves the pack of ZotLit and names the plugin to update", async () => {
    const window = openVault();
    const zotlit = plugin("zotlit", "9.2.0");
    const reader = plugin("zotlit-reader", "9.1.0");
    await window.enable(zotlit, reader);
    await expect.poll(() => window.prompts()).toHaveLength(1);

    window.prompts()[0]!();
    await expect.poll(() => zotlit.runs).toHaveLength(1);
    await window.quiet();
    await expect.poll(() => window.prompts()).toHaveLength(1);
    expect(reader.runs).toHaveLength(0);

    const openPage = vi.fn();
    vi.stubGlobal("open", openPage);
    window.prompts()[0]!();
    await window.quiet();
    expect(openPage).toHaveBeenCalledWith(
      expect.stringContaining("zotlit-reader"),
    );
    expect(window.installs.map(({ version }) => version)).toEqual(["9.2.0"]);
    expect(zotlit.runs).toHaveLength(1);
  });
});
