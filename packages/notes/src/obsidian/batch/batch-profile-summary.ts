import * as m from "@zotlit/plugin-messages/messages.ts";

import type { BatchRunResult } from "./batch-run.ts";

export interface BatchProfileCount {
  label: string;
  created: number;
  updated: number;
}

interface SummaryOptions {
  profiles: readonly BatchProfileCount[];
  kept?: number;
  notFound?: number;
  cancelled: boolean;
  aborted: boolean;
}

export function batchProfileSummaryData(
  result: BatchRunResult,
  options: SummaryOptions,
) {
  return {
    phase: options.aborted
      ? "aborted"
      : options.cancelled
        ? "cancelled"
        : "completed",
    created: options.profiles
      .filter((profile) => profile.created > 0)
      .map(({ label, created }) => ({ label, count: created })),
    updated: options.profiles
      .filter((profile) => profile.updated > 0)
      .map(({ label, updated }) => ({ label, count: updated })),
    failed: result.failed,
    skipped: result.skipped,
    kept: options.kept ?? 0,
    notFound: options.notFound ?? 0,
  };
}

export function batchProfileSummary(
  result: BatchRunResult,
  options: SummaryOptions,
): string {
  const { phase, created, updated, ...counts } = batchProfileSummaryData(
    result,
    options,
  );
  const message =
    phase === "aborted"
      ? m.batch_profile_summary_aborted
      : phase === "cancelled"
        ? m.batch_profile_summary_cancelled
        : m.batch_profile_summary;
  return message({
    ...counts,
    created:
      created.map((group) => m.batch_profile_created(group)).join(", ") ||
      m.batch_profile_created_none(),
    updated:
      updated.map((group) => m.batch_profile_updated(group)).join(", ") ||
      m.batch_profile_updated_none(),
  });
}
