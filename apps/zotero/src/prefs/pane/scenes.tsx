import type { WalCheckpointStatus } from "#notify/freshness.ts";
import type { VNode } from "preact";
import { render } from "preact";

import { DatabaseSection } from "./database-section.tsx";
import { databaseView } from "./model.ts";
import type { ObsidianSettings } from "./obsidian-section.tsx";
import { ObsidianSection } from "./obsidian-section.tsx";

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

const kit = (rows: readonly VNode[]) => (
  <Section id="zotlit-scene" title={{ id: "zotlit-prefs-pane-label" }}>
    <Card>{rows}</Card>
  </Section>
);

const LABEL = { id: "zotlit-pane-database-update" } as const;

const SCENES: Readonly<Record<string, VNode>> = {
  "obsidian.live-updates-off": obsidian({}),
  "obsidian.live-updates-on": obsidian({ liveUpdates: true }),
  "obsidian.address-wrong": obsidian({
    liveUpdates: true,
    address: "localhost:9091",
  }),
  "database.updated": running({ at: EARLIER, result: "done" }),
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
  "kit.buttons": kit(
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
  ),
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

export function show(name: string, pane: Element): void {
  const scene = SCENES[name];
  if (!scene) throw new Error(`no scene ${name}`);
  const mount = pane.ownerDocument.getElementById("zotlit-pane-obsidian")!;
  for (const section of pane.querySelectorAll("groupbox, .zt-root"))
    if (section !== mount) section.remove();
  render(scene, mount);
}
