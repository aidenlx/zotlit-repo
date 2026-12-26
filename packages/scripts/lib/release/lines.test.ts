import { describe, expect, it } from "vitest";

import { PACK_PAIRS, packVersionProblem } from "./lines.ts";

describe("packVersionProblem", () => {
  it.each(PACK_PAIRS)(
    "takes one version for $hostName and its $packName, and else names the command that sets both",
    (pair) => {
      const older = "2.3.0-beta.0";
      const newer = "2.3.0-beta.1";
      expect(packVersionProblem(pair, { host: newer, pack: newer })).toBeNull();
      for (const versions of [
        { host: newer, pack: older },
        { host: older, pack: newer },
      ])
        expect(packVersionProblem(pair, versions)).toContain(
          `pnpm release --${pair.host} `,
        );
    },
  );
});
