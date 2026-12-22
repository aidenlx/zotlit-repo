import { describe, expect, it } from "vitest";

import { newestPapersBound, walkGivesUp } from "./newest-papers.ts";
import { PRODUCTION_TUNING } from "./tuning.ts";

describe("the walk of the newest papers for a page of 30", () => {
  const needed = 31;
  it.each([
    { hasCandidateSet: false, walked: 750, matches: 0, givesUp: false },
    { hasCandidateSet: false, walked: 1000, matches: 3, givesUp: true },
    { hasCandidateSet: false, walked: 1000, matches: 4, givesUp: false },
    { hasCandidateSet: false, walked: 5000, matches: 15, givesUp: true },
    { hasCandidateSet: false, walked: 5000, matches: 16, givesUp: false },
    { hasCandidateSet: true, walked: 250, matches: 7, givesUp: true },
    { hasCandidateSet: true, walked: 250, matches: 8, givesUp: false },
  ])(
    "gives up ($givesUp) at $matches matches in $walked papers, with a candidate set ($hasCandidateSet)",
    ({ hasCandidateSet, walked, matches, givesUp }) => {
      const bound = newestPapersBound(
        needed,
        hasCandidateSet,
        PRODUCTION_TUNING,
      );
      expect(
        walkGivesUp({ matches, walked, needed, bound }, PRODUCTION_TUNING),
      ).toBe(givesUp);
    },
  );
});
