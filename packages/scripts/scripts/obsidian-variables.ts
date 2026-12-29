#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { declaredInCss } from "#css-variables";
import {
  missingObsidianRuntime,
  OBSIDIAN_RUNTIME_VERSION,
} from "#obsidian-runtime";

const root = resolve(import.meta.dirname, "../../..");
const runtime = join(root, `node_modules/.ob-rev-${OBSIDIAN_RUNTIME_VERSION}`);
const stylesheet = join(runtime, "app.css");
if (!existsSync(stylesheet)) throw new Error(missingObsidianRuntime(runtime));

const variables = [...declaredInCss(readFileSync(stylesheet, "utf8"))].sort();
writeFileSync(
  join(root, "packages/scripts/lib/obsidian-variables.json"),
  `${JSON.stringify({ version: OBSIDIAN_RUNTIME_VERSION, variables }, null, 2)}\n`,
);
