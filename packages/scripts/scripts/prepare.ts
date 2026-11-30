#!/usr/bin/env node
import { spawnSync } from "node:child_process";

for (const command of [
  "effect-tsgo patch --no-typescript --oxlint --tsrs",
  "lefthook install",
])
  spawnSync(command, { shell: true, stdio: "inherit" });
