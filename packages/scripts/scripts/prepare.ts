#!/usr/bin/env node
import { spawnSync } from "node:child_process";

import { prepare } from "#prepare";

process.exitCode = prepare(
  (command) => spawnSync(command, { shell: true, stdio: "inherit" }).status,
  (message) => console.error(message),
);
