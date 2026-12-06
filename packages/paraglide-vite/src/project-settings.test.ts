import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const workspaceRoot = resolve(import.meta.dirname, "../../..");

test("the inlang project loads only the installed message format plugin", async () => {
  const settings = JSON.parse(
    await readFile(
      resolve(workspaceRoot, "project.inlang/settings.json"),
      "utf8",
    ),
  ) as { modules: string[] };

  for (const module of settings.modules)
    expect(URL.canParse(module)).toBe(false);
  expect(
    await Promise.all(
      settings.modules.map((module) =>
        realpath(resolve(workspaceRoot, module)),
      ),
    ),
  ).toEqual([
    await realpath(
      fileURLToPath(import.meta.resolve("@inlang/plugin-message-format")),
    ),
  ]);
});
