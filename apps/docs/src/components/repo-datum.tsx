import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { createServerFn } from "@tanstack/react-start";
import { Download, Star } from "lucide-react";
import { Fragment } from "react";

import { GithubMark } from "#components/github-mark.tsx";
import { cn } from "#lib/cn.ts";
import { keepLastGood } from "#lib/keep-last-good.ts";
import { getRepoStats } from "#lib/release-data.ts";
import { hasRepoStats } from "#lib/release-facts.ts";
import { gitConfig, repoUrl } from "#lib/shared.ts";
import * as m from "#paraglide/messages.js";

const loadRepoStats = createServerFn({ method: "GET" }).handler(() =>
  getRepoStats(),
);

export const repoStatsQuery = queryOptions({
  queryKey: ["github", "repo-stats"],
  queryFn: keepLastGood(() => loadRepoStats(), hasRepoStats),
});

function humanize(count: number): string {
  return count < 1000
    ? String(count)
    : `${(count / 1000).toFixed(1).replace(/\.0$/, "")}K`;
}

export function RepoDatum({ className }: { className?: string }) {
  const { data: stats } = useSuspenseQuery(repoStatsQuery);
  const counters = [
    stats.stars !== null
      ? {
          Icon: Star,
          label: m.docs_repo_stars({ count: humanize(stats.stars) }),
          value: humanize(stats.stars),
        }
      : null,
    stats.downloads !== null
      ? {
          Icon: Download,
          label: m.docs_repo_downloads({ count: humanize(stats.downloads) }),
          value: humanize(stats.downloads),
        }
      : null,
  ].filter((counter) => counter !== null);

  return (
    <a
      href={repoUrl}
      target="_blank"
      rel="noreferrer noopener"
      className={cn(
        "group inline-flex items-center gap-2.5 border-l-2 border-fd-primary py-0.75 pl-3 no-underline",
        className,
      )}
    >
      <GithubMark className="size-[15px] shrink-0 text-fd-primary" />
      <span className="font-mono text-label-lg text-fd-muted-foreground tabular-nums transition-colors group-hover:text-fd-foreground">
        <span className="underline decoration-transparent underline-offset-4 transition-colors group-hover:decoration-fd-border">
          {gitConfig.user}/{gitConfig.repo}
        </span>
        {counters.map(({ Icon, label, value }) => (
          <Fragment key={label}>
            <span aria-hidden className="mx-2 text-fd-muted-foreground/50">
              ·
            </span>
            <span aria-label={label} className="whitespace-nowrap">
              <Icon
                aria-hidden
                className="mr-1 inline-block size-3 -translate-y-px align-middle text-fd-primary"
              />
              {value}
            </span>
          </Fragment>
        ))}
      </span>
    </a>
  );
}
