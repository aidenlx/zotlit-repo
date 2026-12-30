import { describe, expect, it, vi } from "vitest";

import type { AccountPage } from "@zotlit/device-grant/cloud.ts";

vi.hoisted(() => {
  (globalThis as { Localization?: unknown }).Localization = class {};
});

import type { Failure, Flow } from "./device-flow.ts";
import type { StatusView } from "./pane-view.ts";
import { cloudView } from "./pane-view.ts";
import type { StorageUsage } from "./storage-usage.ts";

const NAME = "Zotero on lab-mac";
const QUOTA = 10_000_000_000;

const short = (message?: { id: string }) =>
  message?.id.replace(/^zotlit-pane-(?:sync-)?/, "");

const actionsOf = ({ trail = [], below = [] }: StatusView) =>
  [...trail, ...below].map(({ action, label }) => [action, short(label)]);

type FailReason = Failure["reason"];

const failed = (reason: FailReason): Flow =>
  reason === "mint-unknown" || reason === "not-saved"
    ? { _tag: "Failed", reason, credentialName: NAME }
    : { _tag: "Failed", reason };

describe("cloudView during the setup", () => {
  it.each<Flow>([
    { _tag: "Idle" },
    { _tag: "Confirm", server: "https://dav.example.org" },
  ])("offers the setup in $_tag", (flow) => {
    expect(cloudView(flow, { _tag: "Reading" })).toEqual({
      _tag: "SignedOut",
    });
  });

  it.each<{
    flow: Flow;
    step: number;
    title: string;
    userCode?: string;
    actions: string[];
  }>([
    {
      flow: { _tag: "Requesting" },
      step: 1,
      title: "connecting",
      actions: ["cancel"],
    },
    {
      flow: {
        _tag: "Code",
        userCode: "WDJB-MJHT",
        page: "https://account-beta.zotlit.com/device" as AccountPage,
      },
      step: 1,
      title: "code-intro",
      userCode: "WDJB-MJHT",
      actions: ["open-page", "cancel"],
    },
    {
      flow: { _tag: "Minting", credentialName: NAME },
      step: 2,
      title: "finishing",
      actions: [],
    },
    { flow: { _tag: "Writing" }, step: 3, title: "verifying", actions: [] },
    { flow: { _tag: "Verifying" }, step: 3, title: "verifying", actions: [] },
  ])(
    "shows step $step for $flow._tag",
    ({ flow, step, title, userCode, actions }) => {
      const view = cloudView(flow, { _tag: "Reading" });
      if (view._tag !== "SettingUp") throw new Error(view._tag);
      const { status } = view;
      expect([status.tone, status.step, short(status.title)]).toEqual([
        "busy",
        step,
        title,
      ]);
      expect(status.userCode).toBe(userCode);
      expect(actionsOf(status).map(([action]) => action)).toEqual(actions);
    },
  );

  it.each<{
    reason: FailReason;
    title: string;
    note?: unknown;
    unchanged?: true;
    actions: [action: string, label: string][];
  }>([
    {
      reason: "offline",
      title: "failed-offline",
      note: { id: "zotlit-pane-sync-failed-offline-fix" },
      actions: [["set-up", "try-again"]],
    },
    {
      reason: "denied",
      title: "failed-denied",
      unchanged: true,
      actions: [["set-up", "try-again"]],
    },
    {
      reason: "expired",
      title: "failed-expired",
      actions: [["set-up", "new-code"]],
    },
    {
      reason: "plan-required",
      title: "failed-plan",
      unchanged: true,
      actions: [
        ["plans", "plans"],
        ["set-up", "try-again"],
      ],
    },
    {
      reason: "mint-unknown",
      title: "failed-unknown",
      note: {
        id: "zotlit-pane-sync-failed-unknown-fix",
        args: { name: NAME },
      },
      unchanged: true,
      actions: [
        ["account", "account"],
        ["retry-after-check", "checked"],
      ],
    },
    {
      reason: "not-saved",
      title: "failed-not-saved",
      note: {
        id: "zotlit-pane-sync-failed-not-saved-fix",
        args: { name: NAME },
      },
      unchanged: true,
      actions: [
        ["account", "account"],
        ["set-up", "try-again"],
      ],
    },
    {
      reason: "failed",
      title: "failed",
      actions: [["set-up", "try-again"]],
    },
  ])(
    "gives the way on after $reason",
    ({ reason, title, note, unchanged, actions }) => {
      const view = cloudView(failed(reason), { _tag: "Reading" });
      if (view._tag !== "SettingUp") throw new Error(view._tag);
      const { status } = view;
      expect([status.tone, short(status.title)]).toEqual(["error", title]);
      expect(status.note).toEqual(note);
      expect(status.fileSyncUnchanged).toBe(unchanged);
      expect(actionsOf(status)).toEqual(actions);
    },
  );
});

describe("cloudView while file sync is on", () => {
  const open = (usedBytes: number): StorageUsage => ({
    _tag: "Open",
    usedBytes,
    quotaBytes: QUOTA,
  });

  it.each<{
    when: string;
    usage: StorageUsage;
    status: [tone: string, title: string];
    meter?: string;
    facts?: string[];
    actions: string[];
    phoneSetup?: string;
    enabled?: boolean;
  }>([
    {
      when: "the storage is not read yet",
      usage: { _tag: "Reading" },
      status: ["ok", "on"],
      actions: ["files"],
    },
    {
      when: "the storage check failed",
      usage: { _tag: "Failed" },
      status: ["ok", "on"],
      actions: ["files"],
    },
    {
      when: "there is space",
      usage: open(8_900_000_000),
      status: ["ok", "on"],
      meter: "ok",
      facts: [],
      actions: ["files"],
    },
    {
      when: "each file that ZotLit Cloud takes still fits",
      usage: open(9_800_000_000),
      status: ["warning", "near-title"],
      meter: "warning",
      facts: ["free-space"],
      actions: ["files"],
    },
    {
      when: "a large file does not fit",
      usage: open(9_800_000_001),
      status: ["warning", "near-title"],
      meter: "warning",
      facts: ["near", "free-space"],
      actions: ["files"],
    },
    {
      when: "the storage is full",
      usage: open(QUOTA),
      status: ["error", "full-title"],
      meter: "error",
      facts: ["no-upload", "full-stay", "free-space"],
      actions: ["files"],
    },
    {
      when: "the plan ended",
      usage: { _tag: "Locked", usedBytes: 2400, quotaBytes: QUOTA },
      status: ["error", "locked-title"],
      meter: "idle",
      facts: ["no-upload", "locked-download", "locked-delete"],
      actions: ["plans", "files"],
    },
    {
      when: "the account has no plan",
      usage: { _tag: "NoPlan" },
      status: ["error", "no-plan-title"],
      actions: ["plans"],
      phoneSetup: "none",
    },
    {
      when: "file sync is off in Zotero",
      usage: open(0),
      status: ["warning", "off"],
      actions: ["turn-on"],
      enabled: false,
    },
    {
      when: "file sync is off in Zotero and the plan ended",
      usage: { _tag: "Locked", usedBytes: 2400, quotaBytes: QUOTA },
      status: ["error", "locked-title"],
      meter: "idle",
      facts: ["no-upload", "locked-download", "locked-delete"],
      actions: ["plans", "files"],
      enabled: false,
    },
  ])(
    "when $when",
    ({
      usage,
      status: [tone, title],
      meter,
      facts,
      actions,
      phoneSetup = "closed",
      enabled = true,
    }) => {
      const view = cloudView(
        { _tag: "InUse", justMade: false, enabled },
        usage,
      );
      if (view._tag !== "InUse") throw new Error(view._tag);
      const { status } = view;
      const used = status.storage?._tag === "Used" ? status.storage : undefined;
      expect([status.tone, short(status.title)]).toEqual([tone, title]);
      expect(used?.tone).toBe(meter);
      expect(used?.facts.map(({ text }) => short(text))).toEqual(facts);
      expect(actionsOf(status).map(([action]) => action)).toEqual(actions);
      expect(view.phoneSetup).toBe(phoneSetup);
    },
  );

  it("opens the phone setup right after the setup of this Zotero", () => {
    expect(
      cloudView({ _tag: "InUse", justMade: true, enabled: true }, open(0)),
    ).toMatchObject({ phoneSetup: "open" });
  });
});
