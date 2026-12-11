import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect } from "effect";
import { afterEach, vi } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import { testNotifier } from "./__fixtures__/notifier.ts";
import { MemoryVault } from "./__fixtures__/obsidian-vault.ts";

import { resetMockPlatform, setMockPlatform } from "#__mocks__/obsidian.ts";
import { exportTimestamp, saveFile } from "#file-save.ts";
import { noticeText } from "#notice.ts";
import { Notifier } from "#notifier.ts";
import { layerVaultFrom, Vault } from "#obsidian-vault.ts";

const NAME = "zotlit-logs-20261210-153000.zip";
const BYTES = new Uint8Array([80, 75, 5, 6, 1, 2, 3]);
const blob = () => new Blob([BYTES], { type: "application/zip" });

afterEach(() => {
  resetMockPlatform();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("saveFile", () => {
  it.effect("downloads the file on desktop and leaves the vault alone", () =>
    Effect.gen(function* () {
      setMockPlatform({ isMobile: false });
      const clicked: { download: string; href: string }[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function (this: HTMLAnchorElement) {
          clicked.push({ download: this.download, href: this.href });
        },
      );
      yield* saveFile(blob(), NAME).pipe(
        Effect.provideService(
          Vault,
          stubService<Vault["Service"]>("Vault", {}),
        ),
        Effect.provideService(
          Notifier,
          stubService<Notifier["Service"]>("Notifier", {}),
        ),
      );
      expect(clicked.map((link) => link.download)).toEqual([NAME]);
      expect(clicked[0]!.href).toMatch(/^blob:/);
    }),
  );

  it.effect(
    "writes the file to the vault root on mobile and names it in a notice",
    () =>
      Effect.gen(function* () {
        setMockPlatform({ isMobile: true });
        const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
        const source = new MemoryVault();
        const notifier = testNotifier();
        yield* saveFile(blob(), NAME).pipe(
          Effect.provide([layerVaultFrom(source), notifier.layer]),
        );
        expect(click).not.toHaveBeenCalled();
        expect(new Uint8Array(source.binaries.get(NAME)!)).toEqual(BYTES);
        expect(notifier.notices.map((n) => n.messages.map(noticeText))).toEqual(
          [[`Saved ${NAME} in your vault.`]],
        );
      }),
  );

  it.effect(
    "numbers the name on mobile when the vault already holds that name",
    () =>
      Effect.gen(function* () {
        setMockPlatform({ isMobile: true });
        const source = new MemoryVault();
        source.add("Items.csv", "earlier export");
        source.add("Items 1.csv", "earlier export");
        const notifier = testNotifier();
        yield* saveFile(blob(), "Items.csv").pipe(
          Effect.provide([layerVaultFrom(source), notifier.layer]),
        );
        expect(source.contents.get("Items.csv")).toBe("earlier export");
        expect(new Uint8Array(source.binaries.get("Items 2.csv")!)).toEqual(
          BYTES,
        );
        expect(notifier.notices.map((n) => n.messages.map(noticeText))).toEqual(
          [["Saved Items 2.csv in your vault."]],
        );
      }),
  );
});

const localEpoch = (wallTime: string): number =>
  DateTime.toEpochMillis(
    DateTime.makeZonedUnsafe(wallTime, {
      timeZone: DateTime.zoneMakeLocal(),
      adjustForTimeZone: true,
    }),
  );

const cases = [
  ["2026-01-05T09:04:03.000", "20260105-090403"],
  ["2026-07-14T14:18:23.708", "20260714-141823"],
  ["2026-12-10T00:00:00.999", "20261210-000000"],
  ["2026-12-31T23:59:59.999", "20261231-235959"],
] as const;

const RealTemporal = (globalThis as { Temporal?: typeof Temporal }).Temporal;

describe("exportTimestamp", () => {
  it("formats local wall time as YYYYMMDD-HHMMSS where Temporal is undefined", () => {
    vi.stubGlobal("Temporal", undefined);
    for (const [wallTime, expected] of cases)
      expect(exportTimestamp(localEpoch(wallTime))).toBe(expected);
  });

  it.skipIf(RealTemporal === undefined)(
    "matches the text of the Temporal plain date and time",
    () => {
      const pad = (n: number): string => n.toString().padStart(2, "0");
      for (const [wallTime] of cases) {
        const epoch = localEpoch(wallTime);
        const now = RealTemporal!.Instant.fromEpochMilliseconds(epoch)
          .toZonedDateTimeISO(RealTemporal!.Now.timeZoneId())
          .toPlainDateTime();
        expect(exportTimestamp(epoch)).toBe(
          `${now.year}${pad(now.month)}${pad(now.day)}-${pad(now.hour)}${pad(now.minute)}${pad(now.second)}`,
        );
      }
    },
  );
});
