import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import {
  acquireDesktopSlot,
  readDesktopSlotStatus,
} from "@zotlit/scripts/desktop-slot";
import { DEVICE_DIR_ENV, emulatorAdmission } from "@zotlit/scripts/device-slot";

import { WalkSession } from "./session.ts";

describe("the Lease of a walk session", () => {
  it("renews on each request and ends the slot when the session is idle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "walk-lease-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    vi.stubEnv(DEVICE_DIR_ENV, dir);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });

    let ended: unknown;
    const slot = await acquireDesktopSlot({
      admission: { ...emulatorAdmission(dir), memoryGate: false },
      command: "walk lease test",
      worktree: "/walk",
      silenceMs: 1_500,
      pollMs: 25,
      signals: false,
      onLeaseEnd: (owner) => {
        ended = owner;
      },
    });
    onTestFinished(() => slot.release());

    const out = join(dir, "out");
    await mkdir(out, { recursive: true });
    const messagesFile = join(dir, "messages.json");
    await writeFile(messagesFile, "{}");
    const session = new WalkSession({
      vaultId: "walk",
      out,
      hostOut: out,
      messagesFile,
      record: false,
      source: null,
    });

    const lease = async () =>
      (
        await readDesktopSlotStatus({
          admission: emulatorAdmission(dir),
        })
      ).holders[0]!;

    const epoch = (iso: string) => Temporal.Instant.from(iso).epochMilliseconds;
    const before = epoch((await lease()).leaseEndsAt!);
    await expect
      .poll(
        async () => {
          expect(await session.handle({ verb: "ping" })).toMatchObject({
            ok: true,
          });
          const current = await lease();
          return (
            epoch(current.leaseEndsAt!) > before &&
            current.progress?.what === "walk ping"
          );
        },
        { timeout: 5_000, interval: 50 },
      )
      .toBe(true);
    expect(await session.handle({ verb: "steps" })).toMatchObject({ ok: true });
    expect((await lease()).progress?.what).toBe("walk steps");

    await vi.waitFor(() => expect(ended).toBeDefined(), { timeout: 5_000 });
  });
});
