import type { QueryViewValue } from "#worker/item-query/query-view.ts";

import { cn } from "@zotlit/obsidian-kit/utils.ts";

import {
  matchParts,
  matchPlace,
  readMatches,
} from "#core/query-view/view-search.ts";

export function MatchList({
  value,
  className,
}: {
  value: QueryViewValue | undefined;
  className?: string;
}) {
  const matches = readMatches(value);
  if (matches === null || matches.length === 0) return null;
  return (
    <span
      data-query-matches={matches.length}
      className={cn("zt:block zt:whitespace-normal", className)}
    >
      {matches.map((match, at) => (
        <span
          key={at}
          data-query-match={match.kind}
          className="zt:block zt:min-w-0 zt:[overflow-wrap:anywhere] zt:not-first:mt-0.5"
        >
          <span className="zt:me-1 zt:text-xs zt:text-muted-foreground">
            {matchPlace(match)}
          </span>
          {matchParts(match).map((part, place) =>
            part.marked ? (
              <mark
                key={place}
                className="zt:rounded-xs zt:bg-(--highlight-background) zt:text-(--text-normal)"
              >
                {part.text}
              </mark>
            ) : (
              part.text
            ),
          )}
        </span>
      ))}
    </span>
  );
}
