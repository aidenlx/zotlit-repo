// PROTOTYPE. Database Status in the pane, and the one setting that it reports on.
import type { WalCheckpointStatus } from "#notify/freshness.ts";
import { useState } from "preact/hooks";

import type { Tone } from "./parts.tsx";
import {
  Button,
  focusRing,
  Group,
  muted,
  Row,
  Section,
  StatusRow,
  t,
} from "./parts.tsx";

import { databaseStatusMenuModel } from "#status/model.ts";

function statusOf(status: WalCheckpointStatus, now: Date) {
  const time = databaseStatusMenuModel(status, now).timestampArgs?.time;
  const failed = status.lastRun?.result === "failed";
  const old = status.active && (failed || !status.automaticEnabled);
  const tone: Tone = old ? "warning" : time === undefined ? "idle" : "ok";
  return { time, failed, old, tone };
}

function Status({
  status,
  onUpdate,
}: {
  status: WalCheckpointStatus;
  onUpdate: () => void;
}) {
  const [now] = useState(() => new Date());
  const { time, failed, old, tone } = statusOf(status, now);
  return (
    <StatusRow
      tone={tone}
      trail={
        <Button
          label={
            failed
              ? "zotlit-pane-sync-try-again"
              : "zotlit-pane-database-update"
          }
          onClick={onUpdate}
        />
      }
    >
      {time === undefined ? (
        <p class="zt:font-semibold" {...t("zotlit-pane-database-never")} />
      ) : (
        <p
          class="zt:font-semibold"
          {...t(
            failed
              ? "zotlit-pane-database-failed"
              : "zotlit-pane-database-updated",
            { time },
          )}
        />
      )}
      {old && (
        <p
          {...t(
            failed ? "zotlit-pane-database-safe" : "zotlit-pane-database-old",
          )}
        />
      )}
    </StatusRow>
  );
}

export function DatabaseSection({
  status,
  onKeep,
  onUpdate,
}: {
  status: WalCheckpointStatus;
  onKeep: (on: boolean) => void;
  onUpdate: () => void;
}) {
  return (
    <Section id="zotlit-database" title="zotlit-pane-database-section">
      <Group>
        {status.active ? (
          <>
            <Status status={status} onUpdate={onUpdate} />
            <Row
              lead={
                <input
                  id="zotlit-database-keep"
                  class={`zt-checkbox ${focusRing}`}
                  type="checkbox"
                  aria-describedby="zotlit-database-note"
                  checked={status.automaticEnabled}
                  onChange={(event) => onKeep(event.currentTarget.checked)}
                />
              }
            >
              <label
                for="zotlit-database-keep"
                {...t("zotlit-pane-database-keep")}
              />
              <p
                id="zotlit-database-note"
                class={muted}
                {...t("zotlit-pane-database-note")}
              />
            </Row>
          </>
        ) : (
          <StatusRow tone="ok">
            <p class="zt:font-semibold" {...t("zotlit-pane-database-direct")} />
            <p class={muted} {...t("zotlit-pane-database-direct-note")} />
          </StatusRow>
        )}
      </Group>
    </Section>
  );
}
