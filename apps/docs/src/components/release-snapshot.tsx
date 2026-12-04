import type { ReleaseSnapshot } from "#lib/release-data.ts";
import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import type { ReactNode } from "react";
import { createContext, use } from "react";

import { keepLastGood } from "#lib/keep-last-good.ts";
import { getReleaseSnapshot } from "#lib/release-data.ts";
import { hasReleaseFacts } from "#lib/release-facts.ts";

const SnapshotContext = createContext<ReleaseSnapshot | null>(null);

const loadReleaseSnapshot = createServerFn({ method: "GET" }).handler(() =>
  getReleaseSnapshot(),
);

export const releaseSnapshotQuery = queryOptions({
  queryKey: ["github", "release-snapshot"],
  queryFn: keepLastGood(() => loadReleaseSnapshot(), hasReleaseFacts),
});

function ReleaseSnapshotProvider({ children }: { children: ReactNode }) {
  const { data } = useSuspenseQuery(releaseSnapshotQuery);
  return <SnapshotContext value={data}>{children}</SnapshotContext>;
}

export function WithReleaseSnapshot({
  needsReleaseSnapshot,
  children,
}: {
  needsReleaseSnapshot: boolean;
  children: ReactNode;
}) {
  return needsReleaseSnapshot ? (
    <ReleaseSnapshotProvider>{children}</ReleaseSnapshotProvider>
  ) : (
    children
  );
}

export function useReleaseSnapshot(): ReleaseSnapshot | null {
  return use(SnapshotContext);
}
