import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const root = join(import.meta.dirname, "../../..");
const shellOnly = [
  /;/,
  /(?:^|&&|\|\|)\s*[A-Za-z_]\w*=/,
  /(?:^|&&|\|\|)\s*[^\s&|]+\.ts\b/,
];

it("writes each manifest script so that cmd.exe on Windows runs it as sh does", () => {
  const manifests = execFileSync(
    "git",
    ["ls-files", ":(glob)package.json", ":(glob)**/package.json"],
    { cwd: root, encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);
  const shellScripts = manifests.flatMap((manifest) => {
    const { scripts = {} } = JSON.parse(
      readFileSync(join(root, manifest), "utf8"),
    ) as { scripts?: Record<string, string> };
    return Object.entries(scripts)
      .filter(([, command]) => shellOnly.some((form) => form.test(command)))
      .map(([name, command]) => `${manifest} ${name}: ${command}`);
  });

  expect(shellScripts).toEqual([]);
});
