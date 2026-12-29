// PROTOTYPE. Database Status in the pane, and the one setting that it reports on.
import type { WalCheckpointStatus } from "#notify/freshness.ts";
import { useState } from "preact/hooks";

import {
  Button,
  focusRing,
  Live,
  muted,
  Notice,
  row,
  Section,
  t,
  underCheckbox,
} from "./parts.tsx";

import { databaseStatusMenuModel } from "#status/model.ts";

const stack = "zt:flex zt:flex-col zt:items-start zt:gap-2";

function Status({ status }: { status: WalCheckpointStatus }) {
  const [now] = useState(() => new Date());
  const time = databaseStatusMenuModel(status, now).timestampArgs?.time;
  if (status.lastRun?.result === "failed")
    return (
      <Notice tone="warning">
        <p {...t("zotlit-pane-database-failed", { time: time! })} />
      </Notice>
    );
  if (status.active && !status.automaticEnabled)
    return (
      <Notice tone="warning">
        <p {...t("zotlit-pane-database-off")} />
      </Notice>
    );
  return time === undefined ? (
    <p class={muted} {...t("zotlit-pane-database-never")} />
  ) : (
    <p class={muted} {...t("zotlit-pane-database-updated", { time })} />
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
  const problem =
    status.active &&
    (!status.automaticEnabled || status.lastRun?.result === "failed");
  return (
    <Section id="zotlit-database" title="zotlit-pane-database-section">
      {status.active ? (
        <>
          <div>
            <div class="zt:flex zt:items-center zt:gap-1">
              <input
                id="zotlit-database-keep"
                class={`zt-checkbox ${focusRing}`}
                type="checkbox"
                aria-describedby="zotlit-database-note"
                checked={status.automaticEnabled}
                onChange={(event) => onKeep(event.currentTarget.checked)}
              />
              <label
                for="zotlit-database-keep"
                {...t("zotlit-pane-database-keep")}
              />
            </div>
            <p
              id="zotlit-database-note"
              class={`${muted} ${underCheckbox} zt:mt-1`}
              {...t("zotlit-pane-database-note")}
            />
          </div>
          <div class={`${underCheckbox} ${problem ? stack : row}`}>
            <Live role="status">
              <Status status={status} />
            </Live>
            <Button
              label={
                status.lastRun?.result === "failed"
                  ? "zotlit-pane-sync-try-again"
                  : "zotlit-pane-database-update"
              }
              onClick={onUpdate}
            />
          </div>
        </>
      ) : (
        <p {...t("zotlit-pane-database-direct")} />
      )}
    </Section>
  );
}
