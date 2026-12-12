import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

import { pinnedObsidianApk } from "@zotlit/scripts/android-emulator";
import { acquireDesktopSlot, SLOT_HOST } from "@zotlit/scripts/desktop-slot";
import {
  DEVICE_DIR_ENV,
  DEVICE_SLOT_ENV,
  emulatorAdmission,
} from "@zotlit/scripts/device-slot";

import { afterFailedSetup, holdEmulator } from "./mobile-setup.ts";

import { OBSIDIAN_APK_SHA256, OBSIDIAN_VERSION } from "#obsidian-version.ts";

it("stops the server and the emulator when the evidence write fails", async () => {
  const stopped: string[] = [];
  using error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  await afterFailedSetup(
    () => Promise.reject(new Error("disk full")),
    async () => {
      stopped.push("server", "emulator");
    },
  );
  expect(stopped).toEqual(["server", "emulator"]);
  expect(error).toHaveBeenCalledWith(
    "The evidence of the failed set-up was not saved: Error: disk full",
  );
});

it("gives the device slot the APK that the journeys pin", async () => {
  expect(await pinnedObsidianApk()).toEqual({
    version: OBSIDIAN_VERSION,
    sha256: OBSIDIAN_APK_SHA256,
  });
});

it("starts no second emulator inside a hand hold of the Emulator Slot", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mobile-setup-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  using held = await acquireDesktopSlot({
    admission: { ...emulatorAdmission(dir), memoryGate: false },
    command: "pnpm device-slot run --device emulator -- sleep 600",
    worktree: "/hand",
    manual: true,
    signals: false,
    host: { ...SLOT_HOST, env: {} },
  });
  vi.stubEnv(DEVICE_DIR_ENV, dir);
  vi.stubEnv(DEVICE_SLOT_ENV, held.owner.token);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  await expect(holdEmulator(dir)).rejects.toThrow(
    `This run inherited ${DEVICE_SLOT_ENV}=${held.owner.token}, a hold of the Emulator Slot by pid ${process.pid} (pnpm device-slot run --device emulator -- sleep 600), and its emulator is that holder's.`,
  );
});
