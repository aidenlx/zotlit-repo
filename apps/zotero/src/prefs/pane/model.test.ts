import type { WalCheckpointStatus } from "#notify/freshness.ts";
import { describe, expect, it } from "vitest";

import { databaseView, isAddress } from "./model.ts";

const NOW = new Date("2026-06-01T06:00:00Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);

describe("databaseView", () => {
  const cases: {
    when: string;
    status: WalCheckpointStatus;
    view: [tone: string, title: string, note?: string, update?: string];
  }[] = [
    {
      when: "the last update is a minute old",
      status: {
        active: true,
        automaticEnabled: true,
        lastRun: { at: ago(60), result: "done" },
      },
      view: ["ok", "updated", undefined, "database-update"],
    },
    {
      when: "the last update is seconds old",
      status: {
        active: true,
        automaticEnabled: true,
        lastRun: { at: ago(59), result: "done" },
      },
      view: ["ok", "updated-now", undefined, "database-update"],
    },
    {
      when: "no update ran since Zotero started",
      status: { active: true, automaticEnabled: true, lastRun: null },
      view: ["idle", "never", undefined, "database-update"],
    },
    {
      when: "the user turned automatic updates off",
      status: {
        active: true,
        automaticEnabled: false,
        lastRun: { at: ago(300), result: "done" },
      },
      view: ["warning", "updated", "old", "database-update"],
    },
    {
      when: "an update failed",
      status: {
        active: true,
        automaticEnabled: true,
        lastRun: { at: ago(300), result: "failed" },
      },
      view: ["warning", "failed", "safe", "try-again"],
    },
    {
      when: "an update failed while automatic updates are off",
      status: {
        active: true,
        automaticEnabled: false,
        lastRun: { at: ago(1), result: "failed" },
      },
      view: ["warning", "failed-now", "safe", "try-again"],
    },
    {
      when: "Zotero writes to the database file directly",
      status: { active: false, reason: "not-wal", lastRun: null },
      view: ["ok", "direct", "direct-note"],
    },
    {
      when: "ZotLit could not read how Zotero writes",
      status: { active: false, reason: "probe-failed", lastRun: null },
      view: ["error", "stopped", "stopped-note"],
    },
  ];

  it.each(cases)("when $when", ({ status, view: expected }) => {
    const { tone, title, note, updateLabel, automatic } = databaseView(
      status,
      NOW,
    );
    const short = (message?: { id: string }) =>
      message?.id.replace(/^zotlit-pane-(?:database-(?!update$))?/, "");

    expect([tone, short(title), short(note), short(updateLabel)]).toEqual(
      Array.from({ length: 4 }, (_, index) => expected[index]),
    );
    expect(automatic).toBe(status.active ? status.automaticEnabled : undefined);
  });
});

it.each([
  ["http://localhost:9091", true],
  ["https://zotlit.example:9091/", true],
  ["localhost:9091", false],
  ["file:///tmp", false],
  ["http://", false],
  ["", false],
])("takes %o as an address: %o", (text, accepted) => {
  expect(isAddress(text)).toBe(accepted);
});
