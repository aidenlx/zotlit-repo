import assert from "node:assert/strict";
import { it } from "node:test";

import config from "./oxlint.base.ts";

it("lets a layer folder use Node only when its zone has Node", () => {
  const exempt = (config.overrides ?? [])
    .filter(
      (override) =>
        (override.rules as Record<string, unknown> | undefined)?.[
          "zotlit-runtime/no-node-builtin"
        ] === "off",
    )
    .flatMap((override) => override.files);
  assert.ok(exempt.includes("**/src/desktop/**"));
  for (const folder of ["worker", "core", "obsidian"])
    assert.ok(!exempt.includes(`**/src/${folder}/**`));
});
