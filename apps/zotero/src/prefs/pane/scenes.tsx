import type { Failure, Flow } from "#cloud/device-flow.ts";
import type { StorageUsage } from "#cloud/storage-usage.ts";
import type { WalCheckpointStatus } from "#notify/freshness.ts";
import { Redacted } from "effect";
import type { VNode } from "preact";
import { render } from "preact";

import type { AccountPage } from "@zotlit/device-grant/cloud.ts";

import { CloudSection } from "./cloud-section.tsx";
import { DatabaseSection } from "./database-section.tsx";
import { databaseView } from "./model.ts";
import type { ObsidianSettings } from "./obsidian-section.tsx";
import { ObsidianSection } from "./obsidian-section.tsx";

import { cloudView } from "#cloud/pane-view.ts";
import { phoneValues } from "#cloud/phone-values.ts";
import { Button } from "#prefs/ui/button.tsx";
import { Card } from "#prefs/ui/card.tsx";
import { Meter } from "#prefs/ui/meter.tsx";
import { Row } from "#prefs/ui/row.tsx";
import { Section } from "#prefs/ui/section.tsx";

const NOW = new Date("2026-06-01T06:00:00Z");
const EARLIER = new Date("2026-06-01T05:55:00Z");

const ignore = () => undefined;

const obsidian = (settings: Partial<ObsidianSettings>) => (
  <ObsidianSection
    settings={{
      liveUpdates: false,
      address: "http://localhost:9091",
      openIn: "active",
      ...settings,
    }}
    actions={{
      setLiveUpdates: ignore,
      setAddress: ignore,
      setOpenIn: ignore,
    }}
  />
);

const database = (status: WalCheckpointStatus) => (
  <DatabaseSection
    view={databaseView(status, NOW)}
    quiet
    actions={{ setAutomatic: ignore, update: ignore }}
  />
);

const running = (
  lastRun: Extract<WalCheckpointStatus, { active: true }>["lastRun"],
  automaticEnabled = true,
) => database({ active: true, automaticEnabled, lastRun });

const GB = 1_000_000_000;
const quotaBytes = 10 * GB;

const NAME = "Zotero on ada-mac";

const cloud = (flow: Flow, usage: StorageUsage = { _tag: "Reading" }) => (
  <CloudSection
    view={cloudView(flow, usage)}
    phoneValues={phoneValues({
      address: { scheme: "https", url: "storage.zotlit.com" },
      username: "wd_7f3k9q2m",
      password: Redacted.make("example-password-for-shots"),
    })}
    actions={{ act: ignore, copy: ignore, showPassword: ignore }}
  />
);
const inUse = (usage: StorageUsage, enabled = true) =>
  cloud({ _tag: "InUse", justMade: false, enabled }, usage);
const failed = (
  reason: Exclude<Failure, { credentialName: string }>["reason"],
) => cloud({ _tag: "Failed", reason });
const justMade = cloud(
  { _tag: "InUse", justMade: true, enabled: true },
  { _tag: "Open", usedBytes: 0, quotaBytes },
);

const kit = (rows: readonly VNode[]) => (
  <Section id="zotlit-scene" title={{ id: "zotlit-prefs-pane-label" }}>
    <Card>{rows}</Card>
  </Section>
);

const LABEL = { id: "zotlit-pane-database-update" } as const;

const buttons = kit(
  (["default", "cta", "warning", "destructive"] as const).map((variant) => (
    <Row
      key={variant}
      trail={
        <div className="zt:flex zt:gap-2">
          <Button variant={variant} label={LABEL} onClick={ignore} />
          <Button variant={variant} label={LABEL} onClick={ignore} disabled />
        </div>
      }
    >
      {variant}
    </Row>
  )),
);

const updated = running({ at: EARLIER, result: "done" });
const syncing = inUse({ _tag: "Open", usedBytes: 2.4 * GB, quotaBytes });

const SCENES: Readonly<Record<string, VNode>> = {
  "pane.whole": (
    <>
      {obsidian({ liveUpdates: true })}
      {syncing}
      {updated}
    </>
  ),
  "obsidian.live-updates-off": obsidian({}),
  "obsidian.live-updates-on": obsidian({ liveUpdates: true }),
  "obsidian.address-wrong": obsidian({
    liveUpdates: true,
    address: "localhost:9091",
  }),
  "database.updated": updated,
  "database.updated-now": running({ at: NOW, result: "done" }),
  "database.never-updated": running(null),
  "database.automatic-off": running({ at: EARLIER, result: "done" }, false),
  "database.update-failed": running({ at: EARLIER, result: "failed" }),
  "database.direct": database({
    active: false,
    reason: "not-wal",
    lastRun: null,
  }),
  "database.stopped": database({
    active: false,
    reason: "probe-failed",
    lastRun: null,
  }),
  "cloud.signed-out": cloud({ _tag: "Idle" }),
  "cloud.connecting": cloud({ _tag: "Requesting" }),
  "cloud.code": cloud({
    _tag: "Code",
    userCode: "BDWP-HQPK",
    page: "https://account.zotlit.com/device" as AccountPage,
  }),
  "cloud.finishing": cloud({ _tag: "Minting", credentialName: NAME }),
  "cloud.verifying": cloud({ _tag: "Verifying" }),
  "cloud.just-made": justMade,
  "cloud.phone-copied": justMade,
  "cloud.in-use": syncing,
  "cloud.turned-off": inUse({ _tag: "Open", usedBytes: 0, quotaBytes }, false),
  "cloud.usage-reading": inUse({ _tag: "Reading" }),
  "cloud.usage-failed": inUse({ _tag: "Failed" }),
  "cloud.near-full-files-fit": inUse({
    _tag: "Open",
    usedBytes: 9.5 * GB,
    quotaBytes,
  }),
  "cloud.near-full": inUse({ _tag: "Open", usedBytes: 9.9 * GB, quotaBytes }),
  "cloud.full": inUse({ _tag: "Open", usedBytes: quotaBytes, quotaBytes }),
  "cloud.plan-ended": inUse({
    _tag: "Locked",
    usedBytes: 2.4 * GB,
    quotaBytes,
  }),
  "cloud.no-plan": inUse({ _tag: "NoPlan" }),
  "cloud.failed-offline": failed("offline"),
  "cloud.failed-denied": failed("denied"),
  "cloud.failed-expired": failed("expired"),
  "cloud.failed-plan": failed("plan-required"),
  "cloud.failed-unknown": cloud({
    _tag: "Failed",
    reason: "mint-unknown",
    credentialName: NAME,
  }),
  "cloud.failed-not-saved": cloud({
    _tag: "Failed",
    reason: "not-saved",
    credentialName: NAME,
  }),
  "cloud.failed": failed("failed"),
  "kit.buttons": buttons,
  "kit.button-focus": buttons,
  "kit.disclosure-focus": syncing,
  "kit.meter": kit(
    (["ok", "warning", "error", "idle"] as const).map((tone, index) => (
      <Row key={tone} tone={tone}>
        <span id={`zotlit-scene-${tone}`}>{tone}</span>
        <Meter
          value={index + 1}
          max={4}
          tone={tone}
          labelledBy={`zotlit-scene-${tone}`}
        />
      </Row>
    )),
  ),
};

export const names = Object.keys(SCENES);

const AFTER_DRAW: Readonly<Record<string, (mount: Element) => void>> = {
  "cloud.phone-copied": (mount) =>
    mount.querySelector<HTMLElement>("dd button")!.click(),
  "kit.button-focus": (mount) => focusByKey(mount, ".zt-button-cta"),
  "kit.disclosure-focus": (mount) => focusByKey(mount, "summary"),
};

function focusByKey(mount: Element, selector: string): void {
  mount.querySelector<HTMLElement>(selector)!.focus({ focusVisible: true });
}

export function show(name: string, pane: Element): void {
  const scene = SCENES[name];
  if (!scene) throw new Error(`no scene ${name}`);
  const mount = pane.ownerDocument.getElementById("zotlit-pane-obsidian")!;
  for (const section of pane.querySelectorAll(".zt-root"))
    if (section !== mount) section.remove();
  render(null, mount);
  render(scene, mount);
  AFTER_DRAW[name]?.(mount);
}
