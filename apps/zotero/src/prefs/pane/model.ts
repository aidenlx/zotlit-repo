import type { FluentMessage } from "#lib/l10n.ts";
import type { WalCheckpointStatus } from "#notify/freshness.ts";
import type { StatusTone } from "#prefs/ui/status-icon.tsx";

import { relativeTime } from "#status/model.ts";

export interface DatabaseView {
  readonly tone: StatusTone;
  readonly title: FluentMessage;
  readonly note?: FluentMessage;
  readonly updateLabel?: FluentMessage;
  readonly automatic?: boolean;
}

const MINUTE_MS = 60_000;

function runTitle(
  { at, result }: { at: Date; result: "done" | "failed" },
  now: Date,
): FluentMessage {
  const recent = now.getTime() - at.getTime() < MINUTE_MS;
  if (result === "done")
    return recent
      ? { id: "zotlit-pane-database-updated-now" }
      : {
          id: "zotlit-pane-database-updated",
          args: { time: relativeTime(at, now) },
        };
  return recent
    ? { id: "zotlit-pane-database-failed-now" }
    : {
        id: "zotlit-pane-database-failed",
        args: { time: relativeTime(at, now) },
      };
}

export function databaseView(
  status: WalCheckpointStatus,
  now: Date,
): DatabaseView {
  if (!status.active)
    return status.reason === "not-wal"
      ? {
          tone: "ok",
          title: { id: "zotlit-pane-database-direct" },
          note: { id: "zotlit-pane-database-direct-note" },
        }
      : {
          tone: "error",
          title: { id: "zotlit-pane-database-stopped" },
          note: { id: "zotlit-pane-database-stopped-note" },
        };
  const { lastRun, automaticEnabled: automatic } = status;
  const failed = lastRun?.result === "failed";
  return {
    tone: failed || !automatic ? "warning" : lastRun === null ? "idle" : "ok",
    title:
      lastRun === null
        ? { id: "zotlit-pane-database-never" }
        : runTitle(lastRun, now),
    ...(failed
      ? { note: { id: "zotlit-pane-database-safe" } }
      : !automatic && { note: { id: "zotlit-pane-database-old" } }),
    updateLabel: {
      id: failed ? "zotlit-pane-try-again" : "zotlit-pane-database-update",
    },
    automatic,
  };
}

export function isAddress(text: string): boolean {
  const protocol = URL.parse(text)?.protocol;
  return protocol === "http:" || protocol === "https:";
}
