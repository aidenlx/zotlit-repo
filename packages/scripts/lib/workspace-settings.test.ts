import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

import { getWorkspaceRoot } from "#package-roots";

const root = await getWorkspaceRoot(import.meta.dirname);

const setting = (name: string) =>
  execFileSync("pnpm", ["config", "get", name], {
    cwd: root,
    encoding: "utf8",
  }).trim();

const fix =
  "keep minimumReleaseAge at 1440 minutes or more and minimumReleaseAgeStrict: true in pnpm-workspace.yaml, so a compromised release is found before it installs; exempt one package with minimumReleaseAgeExclude";

it("pnpm installs only registry versions published a day ago or earlier", () => {
  expect(Number(setting("minimumReleaseAge")), fix).toBeGreaterThanOrEqual(
    1440,
  );
  expect(setting("minimumReleaseAgeStrict"), fix).toBe("true");
  const exclude = setting("minimumReleaseAgeExclude");
  expect(
    (exclude === "undefined" ? [] : (JSON.parse(exclude) as string[])).filter(
      (name) => name.includes("*"),
    ),
    fix,
  ).toEqual([]);
});
