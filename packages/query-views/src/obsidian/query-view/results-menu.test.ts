// @vitest-environment happy-dom
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { afterEach, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { MemoryVault } from "@zotlit/obsidian-kit/__fixtures__/obsidian-vault.ts";
import {
  resetMockPlatform,
  setMockPlatform,
} from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import { noticeText } from "@zotlit/obsidian-kit/notice.ts";
import { layerVaultFrom } from "@zotlit/obsidian-kit/obsidian-vault.ts";

import { saveResults } from "./results-menu.tsx";

const TABLE = {
  header: ["Title", "Creators", "Year"],
  body: [
    ["Deep learning, a review", "LeCun; Bengio; Hinton", "2015"],
    ['Über "Ordnung"', "Müller", "1998"],
  ],
};

const BOM = [0xef, 0xbb, 0xbf];
const CSV_TEXT =
  "Title,Creators,Year\r\n" +
  '"Deep learning, a review",LeCun; Bengio; Hinton,2015\r\n' +
  '"Über ""Ordnung""",Müller,1998\r\n';
const CSV_BYTES = [...BOM, ...new TextEncoder().encode(CSV_TEXT)];

afterEach(() => {
  resetMockPlatform();
  vi.restoreAllMocks();
});

describe("saveResults", () => {
  it.effect(
    "writes the CSV to the vault root on mobile and names it in a notice",
    () =>
      Effect.gen(function* () {
        setMockPlatform({ isMobile: true });
        const click = vi.spyOn(HTMLAnchorElement.prototype, "click");
        const vault = new MemoryVault();
        const notifier = testNotifier();
        yield* saveResults("Reading list", TABLE).pipe(
          Effect.provide([layerVaultFrom(vault), notifier.layer]),
        );
        expect(click).not.toHaveBeenCalled();
        expect([...vault.binaries.keys()]).toEqual(["Reading list.csv"]);
        expect([
          ...new Uint8Array(vault.binaries.get("Reading list.csv")!),
        ]).toEqual(CSV_BYTES);
        expect(notifier.notices.map((n) => n.messages.map(noticeText))).toEqual(
          [["Saved Reading list.csv in your vault."]],
        );
      }),
  );

  it.effect("downloads the CSV on desktop and leaves the vault alone", () =>
    Effect.gen(function* () {
      setMockPlatform({ isMobile: false });
      const blobs = vi.spyOn(URL, "createObjectURL");
      const downloads: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
        function (this: HTMLAnchorElement) {
          downloads.push(this.download);
        },
      );
      const vault = new MemoryVault();
      const notifier = testNotifier();
      yield* saveResults("Reading list", TABLE).pipe(
        Effect.provide([layerVaultFrom(vault), notifier.layer]),
      );
      expect(downloads).toEqual(["Reading list.csv"]);
      const blob = blobs.mock.calls[0]![0] as Blob;
      expect(blob.type).toBe("text/csv");
      const bytes = yield* Effect.promise(() => blob.arrayBuffer());
      expect([...new Uint8Array(bytes)]).toEqual(CSV_BYTES);
      expect(vault.binaries.size).toBe(0);
      expect(notifier.notices).toEqual([]);
    }),
  );
});
