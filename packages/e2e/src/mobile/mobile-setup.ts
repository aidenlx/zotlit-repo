import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";

import { regex } from "@zotlit/config/regex";
import type { Emulator } from "@zotlit/scripts/android-emulator";
import {
  obsidianApk,
  OBSIDIAN_PACKAGE,
  SERIAL,
  startEmulator,
} from "@zotlit/scripts/android-emulator";
import {
  DesktopSlotBlockedError,
  EXIT_ADMISSION_BLOCKED,
  EXIT_LEASE_ENDED,
  describeLeaseEnd,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";
import {
  acquireEmulatorSlot,
  DEVICE_SLOT_ENV,
  reportEmulatorProgress,
} from "@zotlit/scripts/device-slot";
import type { SlotHold } from "@zotlit/scripts/slot-run";
import { endOnSignals, exitHold, holdInSlot } from "@zotlit/scripts/slot-run";

import {
  adb,
  inObsidian,
  reverse,
  savedLogcat,
  waitForDevice,
} from "./android.ts";

import { OBSIDIAN_APK_SHA256, OBSIDIAN_VERSION } from "#obsidian-version.ts";
import { e2eResultsDir } from "#results-dir.ts";

const root = resolve(import.meta.dirname, "../../../..");
const pluginDirs: Record<string, string> = {
  zotlit: join(root, "apps/obsidian/dist-dev"),
  "zotlit-reader": join(root, "apps/reader/dist-dev"),
};
const PACK_ID = "zotlit-resources";
const servedDirs: Record<string, string> = {
  ...pluginDirs,
  [PACK_ID]: join(root, "apps/resources/dist-dev"),
};

async function recordVersions(evidence: string) {
  const floor = (
    JSON.parse(
      await readFile(join(root, "apps/obsidian/package.json"), "utf8"),
    ) as { obsidian: { mobileFloor: { androidWebView: string } } }
  ).obsidian.mobileFloor.androidWebView;
  const versionOf = async (pkg: string) =>
    regex("versionName=(\\S+)").exec(
      await adb(["shell", "dumpsys", "package", pkg]),
    )?.[1] ?? "";
  const versions = {
    android: (
      await adb(["shell", "getprop", "ro.build.version.release"])
    ).trim(),
    webView:
      regex(
        "Current WebView package \\(name, version\\): \\(\\S+, (\\S+)\\)",
      ).exec(await adb(["shell", "dumpsys", "webviewupdate"]))?.[1] ?? "",
    chrome: await versionOf("com.android.chrome"),
    obsidian: await versionOf(OBSIDIAN_PACKAGE),
  };
  await writeFile(
    join(evidence, "android.json"),
    `${JSON.stringify(versions, null, 2)}\n`,
  );
  if (versions.webView.split(".")[0] !== floor)
    throw new Error(
      `The emulator has WebView ${versions.webView}; the Mobile floor is ${floor}`,
    );
}

async function servePlugin() {
  const server = createServer((request, response) => {
    const [, id = "", name = ""] = new URL(
      request.url ?? "/",
      "http://host",
    ).pathname.split("/");
    response.setHeader("Access-Control-Allow-Origin", "*");
    const dir = Object.hasOwn(servedDirs, id) ? servedDirs[id] : undefined;
    if (!dir || !["main.js", "manifest.json", "styles.css"].includes(name)) {
      response.writeHead(404).end();
      return;
    }
    readFile(join(dir, name)).then(
      (body) => response.writeHead(200).end(body),
      () => response.writeHead(500).end(),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return server;
}

async function installPack(origin: string) {
  await inObsidian(
    async ({ app }, { origin, dir }) => {
      await app.vault.adapter.mkdir(dir);
      for (const name of ["manifest.json", "main.js"]) {
        const answer = await fetch(`${origin}/${name}`);
        if (!answer.ok) throw new Error(`${dir}/${name}: ${answer.status}`);
        await app.vault.adapter.writeBinary(
          `${dir}/${name}`,
          await answer.arrayBuffer(),
        );
      }
    },
    { origin: `${origin}/${PACK_ID}`, dir: `.obsidian/plugins/${PACK_ID}` },
    300_000,
  );
}

export async function afterFailedSetup(
  saveEvidence: () => Promise<void>,
  teardown: () => Promise<void>,
): Promise<void> {
  try {
    await saveEvidence();
  } catch (error) {
    console.error(
      `The evidence of the failed set-up was not saved: ${String(error)}`,
    );
  } finally {
    await teardown();
  }
}

/**
 * Takes the Emulator Slot, so this run and a hand hold of the emulator wait
 * in one queue, and passes the Memory Gate in it. The slot is released only
 * after the emulator has stopped: at the end, at the end of the Lease, on
 * SIGTERM, SIGINT and SIGHUP, and at an end by the Memory Guard.
 */
export async function holdEmulator(evidence: string) {
  let hold: SlotHold<Emulator> | undefined;
  let ending = false;
  const end = async () => {
    ending = true;
    await hold?.end();
  };
  const offSignals = endOnSignals(end);
  const slot = await acquireEmulatorSlot({
    command: "pnpm e2e:mobile",
    silenceMs: SILENCE_LIMIT_MS.e2e,
    signals: false,
    onLeaseEnd: (owner) => {
      console.error(
        `Emulator Slot: ${describeLeaseEnd(owner, Temporal.Now.instant().epochMilliseconds)}. Ending this run with exit ${EXIT_LEASE_ENDED}.`,
      );
      void end().finally(() => exitHold(EXIT_LEASE_ENDED));
    },
  }).catch((error: unknown) => {
    offSignals();
    if (!(error instanceof DesktopSlotBlockedError)) throw error;
    console.error(error.message);
    return process.exit(EXIT_ADMISSION_BLOCKED);
  });
  if (slot.reused) {
    slot.release();
    offSignals();
    throw new Error(
      `This run inherited ${DEVICE_SLOT_ENV}=${slot.owner.token}, a hold of the Emulator Slot by pid ${slot.owner.pid} (${slot.owner.command}), and its emulator is that holder's. Run pnpm e2e:mobile outside that hold: it waits in the queue of the slot and starts its own emulator.`,
    );
  }
  const held = holdInSlot(slot, async (signal) =>
    startEmulator({
      apk: await obsidianApk({
        version: OBSIDIAN_VERSION,
        sha256: OBSIDIAN_APK_SHA256,
      }),
      logFile: join(evidence, "emulator.log"),
      signal,
    }),
  );
  hold = held;
  const untilTheEndExits = new Promise<never>(() => undefined);
  return {
    started: held.started.catch((error: unknown) => {
      if (!ending) throw error;
      return untilTheEndExits;
    }),
    end: async () => {
      await held.end();
      offSignals();
    },
  };
}

export default async function setup() {
  const evidence = e2eResultsDir();
  await mkdir(evidence, { recursive: true });
  const server = await servePlugin();
  const hold = await holdEmulator(evidence).catch((error: unknown) => {
    server.close();
    throw error;
  });
  await hold.started.catch(async (error: unknown) => {
    server.close();
    await hold.end();
    throw error;
  });
  reportEmulatorProgress("the emulator booted");
  const teardown = async () => {
    const forwards = await adb(["forward", "--list"]).catch(() => "");
    for (const line of forwards.split("\n")) {
      const [serial, local] = line.trim().split(" ");
      if (serial === SERIAL && local)
        await adb(["forward", "--remove", local]).catch(() => undefined);
    }
    await adb(["reverse", "--remove-all"]).catch(() => undefined);
    server.close();
    await hold.end();
  };
  try {
    await recordVersions(evidence);
    // Obsidian's page reads this at its start: off, a typed secret shows no last character.
    await adb(["shell", "settings", "put", "system", "show_password", "0"]);
    await adb([
      "shell",
      "am",
      "start",
      "-n",
      `${OBSIDIAN_PACKAGE}/.MainActivity`,
    ]);
    await waitForDevice(
      () =>
        inObsidian(
          () =>
            Array.from(document.querySelectorAll("button")).some(
              (button) => button.textContent.trim() === "Create a vault",
            ),
          undefined,
        ),
      {
        ready: (shown) => shown,
        what: "Obsidian to show its onboarding",
        timeoutMs: 60_000,
      },
    );
    await inObsidian(
      async (_context, { vaultName }) => {
        const shown = async (label: string) => {
          for (let attempt = 0; attempt < 40; attempt++) {
            const element = Array.from(
              document.querySelectorAll<HTMLElement>("button, div"),
            ).findLast(
              (candidate) =>
                candidate.textContent.trim() === label &&
                candidate.offsetParent !== null,
            );
            if (element) return element;
            await new Promise((wait) => setTimeout(wait, 250));
          }
          throw new Error(`The onboarding shows no "${label}"`);
        };
        (await shown("Create a vault")).click();
        (await shown("Continue without sync")).click();
        let input =
          document.querySelector<HTMLInputElement>("input[type=text]");
        for (let attempt = 0; !input && attempt < 40; attempt++) {
          await new Promise((wait) => setTimeout(wait, 250));
          input = document.querySelector<HTMLInputElement>("input[type=text]");
        }
        if (!input) throw new Error("The onboarding shows no vault name field");
        input.value = vaultName;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        (await shown("App storage")).click();
        (await shown("Create a vault")).click();
      },
      { vaultName: "ZotLit E2E" },
    );
    await waitForDevice(
      () =>
        inObsidian(
          ({ app }) => ({
            name: app.vault.getName(),
            ready: app.workspace.layoutReady,
          }),
          undefined,
        ),
      {
        ready: ({ name, ready }) => name === "ZotLit E2E" && ready,
        what: "Obsidian to open the new vault and finish its start-up",
      },
    );
    const { port } = server.address() as AddressInfo;
    for (const reversed of [8898, 8897, port]) await reverse(reversed);
    await installPack(`http://127.0.0.1:${port}`);
    await inObsidian(
      async ({ app }, { origin, ids }) => {
        for (const id of ids) {
          const dir = `.obsidian/plugins/${id}`;
          await app.vault.adapter.mkdir(dir);
          for (const name of ["main.js", "manifest.json", "styles.css"]) {
            const answer = await fetch(`${origin}/${id}/${name}`);
            if (!answer.ok) throw new Error(`${id}/${name}: ${answer.status}`);
            await app.vault.adapter.writeBinary(
              `${dir}/${name}`,
              await answer.arrayBuffer(),
            );
          }
        }
        const plugins = app.plugins as typeof app.plugins & {
          setEnable(enabled: boolean): Promise<void>;
          enablePluginAndSave(id: string): Promise<void>;
        };
        await plugins.loadManifests();
        await plugins.setEnable(true);
        for (const id of ids) await plugins.enablePluginAndSave(id);
      },
      { origin: `http://127.0.0.1:${port}`, ids: Object.keys(pluginDirs) },
    );
    await waitForDevice(
      () =>
        inObsidian(
          ({ app }, { ids }) =>
            ids.every(
              (id) =>
                (
                  app.plugins.plugins as Record<
                    string,
                    { _loaded?: boolean } | undefined
                  >
                )[id]?._loaded === true,
            ),
          { ids: Object.keys(pluginDirs) },
        ),
      {
        ready: (loaded) => loaded,
        what: "ZotLit and ZotLit Reader to finish loading",
      },
    );
  } catch (error) {
    await afterFailedSetup(
      async () =>
        writeFile(
          join(evidence, "logcat.txt"),
          await savedLogcat().catch(() => ""),
        ),
      teardown,
    );
    throw error;
  }
  return teardown;
}
