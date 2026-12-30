#!/usr/bin/env node
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { baseImports } from "@zotlit/config/oxlint";
import {
  loadOxlintConfig,
  oxlintConfigFiles,
} from "@zotlit/config/oxlint-configs";
import { importRestrictionErrors } from "@zotlit/config/restrict-imports";

import { testRuleConfigErrors } from "#oxlint-config";

await yargs(hideBin(process.argv))
  .scriptName("zotlit-oxlint-config")
  .usage(
    "$0\n\nFail when an Oxlint config of this repository drops an import restriction or a test rule of @zotlit/config/oxlint.",
  )
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

const failures: string[] = [];
for (const file of oxlintConfigFiles) {
  const config = await loadOxlintConfig(file);
  for (const error of [
    ...importRestrictionErrors(config, baseImports),
    ...testRuleConfigErrors(config),
  ])
    failures.push(`${file}: ${error}`);
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exitCode = 1;
} else
  console.log(
    `oxlint-config: ${oxlintConfigFiles.length} configs keep the import restrictions and the test rules of @zotlit/config/oxlint.`,
  );
