import type { Tuning } from "./tuning.ts";

/** The most papers that a walk of the newest papers reads to find the matches that a page needs. */
export const newestPapersBound = (
  needed: number,
  hasCandidateSet: boolean,
  { newestPapersPerMatch, newestPapersMax }: Tuning,
): number =>
  hasCandidateSet
    ? Math.min(needed * newestPapersPerMatch, newestPapersMax)
    : newestPapersMax;

/** Whether the walk stops because, at the rate of matches so far, its bound comes before the page is full. */
export const walkGivesUp = (
  {
    matches,
    walked,
    needed,
    bound,
  }: { matches: number; walked: number; needed: number; bound: number },
  { newestPapersFirstLook }: Tuning,
): boolean =>
  walked >= bound * newestPapersFirstLook && matches * bound < needed * walked;
